using System.Collections.Concurrent;
using System.Text.Json;
using AdoLens.Api.Data;
using AdoLens.Api.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace AdoLens.Api.Services;

/// <summary>
/// Agrega datos de todas las organizaciones del usuario. Cada organización se consulta
/// en paralelo y sus errores se devuelven aparte para no bloquear al resto.
/// </summary>
public partial class DevOpsService(AppDbContext db, PatProtector protector, AzureDevOpsClient client, IMemoryCache cache,
    ILogger<DevOpsService> log)
{
    private record OrgCtx(DevOpsOrganization Entity, OrgRef Ref, string Pat);

    private const int MaxParallelPerOrg = 6;

    // ---------------------------------------------------------------- infra

    private async Task<List<OrgCtx>> LoadOrgsAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var q = db.Organizations.AsNoTracking().Where(o => o.UserId == userId);
        if (orgId is not null) q = q.Where(o => o.Id == orgId);
        var list = await q.OrderBy(o => o.Name).ToListAsync(ct);
        return list.Select(o => new OrgCtx(o, ToRef(o), protector.Unprotect(o.EncryptedPat, userId))).ToList();
    }

    public static OrgRef ToRef(DevOpsOrganization o) => new(o.Id, o.Name, o.DisplayName ?? o.Name, o.Color);

    private async Task<Aggregated<T>> ForEachOrgAsync<T>(List<OrgCtx> orgs,
        Func<OrgCtx, Task<IEnumerable<T>>> fn)
    {
        var items = new ConcurrentBag<(int Order, List<T> Data)>();
        var errors = new ConcurrentBag<OrgError>();
        await Task.WhenAll(orgs.Select(async (o, i) =>
        {
            try { items.Add((i, (await fn(o)).ToList())); }
            catch (Exception ex) when (ex is DevOpsException or HttpRequestException or TaskCanceledException)
            {
                log.LogWarning("Error consultando {Org}: {Msg}", o.Ref.Name, ex.Message);
                errors.Add(new OrgError(o.Ref, ex.Message));
            }
        }));
        return new Aggregated<T>(items.OrderBy(x => x.Order).SelectMany(x => x.Data).ToList(),
            errors.OrderBy(e => e.Org.Name).ToList());
    }

    private Task<T> Cached<T>(string key, TimeSpan ttl, Func<Task<T>> factory)
        => cache.GetOrCreateAsync(key, async e =>
        {
            e.AbsoluteExpirationRelativeToNow = ttl;
            return await factory();
        })!;

    private static async Task<List<TOut>> ParallelSelect<TIn, TOut>(IEnumerable<TIn> src, int dop,
        Func<TIn, Task<IEnumerable<TOut>>> fn, CancellationToken ct)
    {
        var bag = new ConcurrentBag<TOut>();
        await Parallel.ForEachAsync(src, new ParallelOptions { MaxDegreeOfParallelism = dop, CancellationToken = ct },
            async (x, _) => { foreach (var r in await fn(x)) bag.Add(r); });
        return bag.ToList();
    }

    // La versión por organización forma parte de la clave de caché: al editar una org se invalida todo lo suyo.
    private static readonly ConcurrentDictionary<Guid, int> Versions = new();
    private static string K(Guid orgId) => $"{orgId}:{Versions.GetValueOrDefault(orgId)}";
    public static void Invalidate(Guid orgId) => Versions.AddOrUpdate(orgId, 1, (_, v) => v + 1);

    // ---------------------------------------------------------------- validación

    public async Task<(bool Ok, string? Error, string? UserName)> ValidateAsync(string org, string pat, CancellationToken ct)
    {
        try
        {
            var data = await client.ConnectionDataAsync(org, pat, ct);
            // Comprobamos también que podemos listar proyectos (permiso mínimo útil).
            await client.GetAsync($"{AzureDevOpsClient.Core(org)}/_apis/projects?$top=1&api-version={AzureDevOpsClient.ApiVersion}", pat, ct);
            return (true, null, data.Str("authenticatedUser", "providerDisplayName"));
        }
        catch (DevOpsException ex) { return (false, ex.Message, null); }
        catch (HttpRequestException ex) { return (false, "No se pudo conectar con Azure DevOps: " + ex.Message, null); }
    }

    // ---------------------------------------------------------------- proyectos

    private Task<List<ProjectDto>> ProjectsOfAsync(OrgCtx o, CancellationToken ct)
        => Cached($"projects:{K(o.Ref.Id)}", TimeSpan.FromMinutes(5), async () =>
            (await client.ProjectsAsync(o.Ref.Name, o.Pat, ct)).Select(p => new ProjectDto(
                o.Ref, p.Str("id") ?? "", p.Str("name") ?? "", p.Str("description"), p.Str("state"),
                p.Str("visibility"), p.Date("lastUpdateTime"),
                $"https://dev.azure.com/{Uri.EscapeDataString(o.Ref.Name)}/{Uri.EscapeDataString(p.Str("name") ?? "")}"))
                .OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToList());

    public async Task<Aggregated<ProjectDto>> GetProjectsAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        return await ForEachOrgAsync<ProjectDto>(orgs, async o => await ProjectsOfAsync(o, ct));
    }

    public async Task<List<RepositoryDto>?> GetRepositoriesAsync(Guid userId, Guid orgId, string projectId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        return await Cached($"repos:{K(o.Ref.Id)}:{projectId}", TimeSpan.FromMinutes(5), async () =>
            (await client.RepositoriesAsync(o.Ref.Name, projectId, o.Pat, ct))
            .Select(r => new RepositoryDto(r.Str("id") ?? "", r.Str("name") ?? "",
                r.Str("defaultBranch")?.Replace("refs/heads/", ""), r.Long("size"), r.Bool("isDisabled"), r.Bool("isFork"),
                r.Str("webUrl"), r.Str("remoteUrl"), r.Str("sshUrl")))
            .OrderBy(r => r.IsDisabled).ThenBy(r => r.Name, StringComparer.OrdinalIgnoreCase).ToList());
    }

    // ---------------------------------------------------------------- pipelines de un proyecto

    public async Task<ProjectPipelinesDto?> GetProjectPipelinesAsync(Guid userId, Guid orgId, string projectId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        return await Cached($"pipelines:{K(o.Ref.Id)}:{projectId}", TimeSpan.FromSeconds(60), async () =>
        {
            var defsT = client.BuildDefinitionsAsync(o.Ref.Name, projectId, o.Pat, ct);
            var yamlT = client.YamlDefinitionsAsync(o.Ref.Name, projectId, o.Pat, ct);
            var relDefsT = client.ReleaseDefinitionsAsync(o.Ref.Name, projectId, o.Pat, ct);
            var relsT = client.RecentReleasesAsync(o.Ref.Name, projectId, o.Pat, ct);

            List<BuildPipelineDto> builds = []; string? buildError = null;
            try
            {
                var yaml = (await yamlT).ToDictionary(d => d.Int("id"));
                builds = (await defsT).Select(d =>
                {
                    var id = d.Int("id");
                    var isYaml = yaml.TryGetValue(id, out var full);
                    var last = d.Prop("latestBuild") ?? d.Prop("latestCompletedBuild");
                    var run = last is { } b ? new PipelineRunSummaryDto(b.Int("id"), b.Str("buildNumber"), b.Str("status") ?? "",
                        b.Str("result"), b.Date("startTime"), b.Date("finishTime"), b.Str("sourceBranch")?.Replace("refs/heads/", ""),
                        b.Str("requestedFor", "displayName"), b.Str("_links", "web", "href")) : null;
                    return new BuildPipelineDto(id, d.Str("name") ?? "", Folder(d.Str("path")), isYaml ? "yaml" : "classic",
                        isYaml ? full.Str("process", "yamlFilename") : null,
                        isYaml ? full.Str("repository", "name") : null,
                        d.Str("queueStatus"), run, d.Str("_links", "web", "href"));
                }).OrderBy(b => b.Folder ?? "").ThenBy(b => b.Name, StringComparer.OrdinalIgnoreCase).ToList();
            }
            catch (DevOpsException ex) { buildError = ex.Message; }

            List<ReleasePipelineDto> releases = []; string? releaseError = null;
            try
            {
                var defs = await relDefsT;
                var recent = await relsT;
                releases = defs.Select(d =>
                {
                    var id = d.Int("id");
                    var ofDef = recent.Where(r => r.Int("releaseDefinition", "id") == id).ToList();
                    var envs = d.Prop("environments") is { ValueKind: JsonValueKind.Array } ea
                        ? ea.EnumerateArray().OrderBy(e => e.Int("rank")).Select(e =>
                        {
                            var name = e.Str("name") ?? "";
                            // La release más reciente que llegó a ejecutarse en este entorno.
                            foreach (var r in ofDef)
                                if (r.Prop("environments") is { ValueKind: JsonValueKind.Array } re)
                                    foreach (var env in re.EnumerateArray())
                                        if ((env.Int("definitionEnvironmentId") == e.Int("id") || env.Str("name") == name)
                                            && env.Str("status") is { } st && st is not ("notStarted" or "undefined"))
                                            return new ReleaseEnvStatusDto(env.Int("id"), name, st, r.Int("id"), r.Str("name"),
                                                env.Date("modifiedOn") ?? r.Date("createdOn"), r.Str("_links", "web", "href"));
                            return new ReleaseEnvStatusDto(0, name, "notStarted", null, null, null, null);
                        }).ToList()
                        : new List<ReleaseEnvStatusDto>();
                    var lastRel = ofDef.FirstOrDefault();
                    // Artefactos: de dónde sale lo que se despliega (pipeline de build, repo Git, feed, contenedor…).
                    var artifacts = d.Prop("artifacts") is { ValueKind: JsonValueKind.Array } aa
                        ? aa.EnumerateArray().Select(a =>
                        {
                            var type = a.Str("type") ?? "";
                            var isBuild = type.Equals("Build", StringComparison.OrdinalIgnoreCase);
                            int? srcId = isBuild && int.TryParse(a.Str("definitionReference", "definition", "id"), out var n) ? n : null;
                            return new ReleaseArtifactDto(a.Str("alias") ?? "", type, a.Bool("isPrimary"), srcId,
                                a.Str("definitionReference", "definition", "name"),
                                a.Str("definitionReference", "project", "id"), a.Str("definitionReference", "project", "name"),
                                a.Str("definitionReference", "defaultVersionBranch", "name") ?? a.Str("definitionReference", "branches", "name"));
                        }).ToList()
                        : new List<ReleaseArtifactDto>();
                    return new ReleasePipelineDto(id, d.Str("name") ?? "", Folder(d.Str("path")), d.Str("_links", "web", "href"),
                        lastRel.ValueKind == JsonValueKind.Undefined ? null : lastRel.Int("id"),
                        lastRel.ValueKind == JsonValueKind.Undefined ? null : lastRel.Str("name"),
                        lastRel.ValueKind == JsonValueKind.Undefined ? null : lastRel.Date("createdOn"), envs, artifacts);
                }).OrderBy(r => r.Folder ?? "").ThenBy(r => r.Name, StringComparer.OrdinalIgnoreCase).ToList();
            }
            catch (DevOpsException ex)
            {
                releaseError = $"No se pudieron leer las releases (¿falta el permiso Release (Read)?): {ex.Message}";
            }
            return new ProjectPipelinesDto(builds, releases, buildError, releaseError);
        });

        static string? Folder(string? path) => path is null or "\\" or "\\\\" ? null : path.Trim('\\');
    }

    // ---------------------------------------------------------------- topología

    /// <summary>
    /// Tecnologías de cada repositorio. Reutiliza el índice de rutas de "Buscar ficheros" y sólo lee unos pocos
    /// ficheros clave por repo; su contenido se cachea por objectId (inmutable), así que tras un cambio sólo se
    /// vuelve a leer lo que ha cambiado.
    /// </summary>
    public async Task<Aggregated<RepoTopologyDto>> GetTopologyAsync(Guid userId, Guid? orgId, bool refresh, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        if (refresh)
            foreach (var o in orgs) { cache.Remove($"repoindex:{K(o.Ref.Id)}"); cache.Remove($"topology:{K(o.Ref.Id)}"); }

        return await ForEachOrgAsync<RepoTopologyDto>(orgs, o => Cached($"topology:{K(o.Ref.Id)}", TimeSpan.FromMinutes(30), async () =>
        {
            var index = await RepoIndexOfAsync(o, ct);
            var list = await ParallelSelect<RepoIndex, RepoTopologyDto>(index, MaxParallelPerOrg, async r =>
            {
                RepoTopologyDto Make(List<TechDto> techs, string? error) => new(o.Ref, r.ProjectId, r.ProjectName, r.Id, r.Name,
                    r.Branch, r.WebUrl, r.Size, r.Files.Length, techs, error, r.Skipped);
                if (r.Skipped || r.Error is not null) return [Make([], r.Error)];

                async Task<string?> Read(string path)
                {
                    if (r.Blobs is null || !r.Blobs.TryGetValue(path, out var oid)) return null;
                    try
                    {
                        return await Cached($"blob:{o.Ref.Id}:{oid}", TimeSpan.FromHours(12),
                            () => client.RepoFileAsync(o.Ref.Name, r.Id, path, o.Pat, ct));
                    }
                    catch (DevOpsException) { return null; }
                }
                try { return [Make(await TechDetector.DetectAsync(r.Files, Read), null)]; }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    log.LogWarning(ex, "Error detectando tecnologías en {Repo}", r.Name);
                    return [Make([], "No se pudo analizar el repositorio.")];
                }
            }, ct);
            return (IEnumerable<RepoTopologyDto>)list
                .OrderBy(x => x.ProjectName, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.RepoName, StringComparer.OrdinalIgnoreCase).ToList();
        }));
    }

    // ---------------------------------------------------------------- service connections

    public async Task<Aggregated<ProjectConnectionsDto>> GetServiceConnectionsAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        return await ForEachOrgAsync<ProjectConnectionsDto>(orgs, o => Cached($"svcconn:{K(o.Ref.Id)}", TimeSpan.FromMinutes(5),
            async () =>
            {
                var projects = await ProjectsOfAsync(o, ct);
                var list = await ParallelSelect<ProjectDto, ProjectConnectionsDto>(projects, MaxParallelPerOrg, async p =>
                {
                    // Un proyecto sin permiso no debe tumbar al resto: el error se queda en su fila.
                    try
                    {
                        var eps = (await client.ServiceEndpointsAsync(o.Ref.Name, p.Name, o.Pat, ct))
                            .Select(e => MapEndpoint(o.Ref, p, e))
                            .OrderBy(e => e.Type).ThenBy(e => e.Name, StringComparer.OrdinalIgnoreCase).ToList();
                        return [new ProjectConnectionsDto(o.Ref, p.Id, p.Name, p.Url, eps, null)];
                    }
                    catch (DevOpsException ex) { return [new ProjectConnectionsDto(o.Ref, p.Id, p.Name, p.Url, [], ex.Message)]; }
                }, ct);
                return (IEnumerable<ProjectConnectionsDto>)list.OrderBy(x => x.ProjectName, StringComparer.OrdinalIgnoreCase).ToList();
            }));
    }

    private static ServiceConnectionDto MapEndpoint(OrgRef org, ProjectDto p, JsonElement e)
    {
        var data = e.Prop("data");
        // Destino legible según el tipo: suscripción de Azure, o la URL del servicio.
        var target = data is { } d
            ? d.Str("subscriptionName") is { } sub ? $"{sub}{(d.Str("scopeLevel") is "ManagementGroup" ? " (MG)" : "")}"
              : d.Str("managementGroupName") ?? d.Str("registry") ?? d.Str("workspaceName")
            : null;
        var refs = e.Prop("serviceEndpointProjectReferences") is { ValueKind: JsonValueKind.Array } a
            ? a.EnumerateArray().Select(r => r.Str("projectReference", "name")).Where(n => n is not null && n != p.Name)
                .Select(n => n!).Distinct().ToList()
            : new List<string>();
        var id = e.Str("id") ?? "";
        return new ServiceConnectionDto(id, e.Str("name") ?? "", e.Str("type") ?? "", e.Str("url"), e.Str("description"),
            e.Str("authorization", "scheme"), e.Prop("isReady") is null || e.Bool("isReady"), e.Bool("isShared") || refs.Count > 0,
            e.Str("owner"), e.Str("createdBy", "displayName"), target, refs,
            $"{AzureDevOpsClient.Core(org.Name)}/{Uri.EscapeDataString(p.Name)}/_settings/adminservices?resourceId={id}");
    }

    // ---------------------------------------------------------------- búsqueda de ficheros

    /// <summary>Blobs: objectId de los ficheros clave (TechDetector.IsKeyFile) para leer su contenido con caché inmutable.</summary>
    private record RepoIndex(string Id, string Name, string? ProjectId, string ProjectName, string? Branch, string? WebUrl,
        string[] Files, string? Error, bool Skipped, long Size = 0, Dictionary<string, string>? Blobs = null);
    private record OrgSearch(List<FileMatchDto> Matches, int Scanned, int Skipped, List<string> RepoErrors);

    private const int MaxFilesPerRepo = 50_000;
    private const int MaxMatches = 2_000;
    private const int MaxContentFiles = 300;
    private const int MaxContentChars = 20_000;

    /// <summary>
    /// Índice de rutas (sólo ficheros, rama por defecto) de todos los repos de una organización.
    /// Es la parte costosa: una llamada por repositorio. Se cachea 30 min y luego cualquier patrón se resuelve en memoria.
    /// </summary>
    private Task<List<RepoIndex>> RepoIndexOfAsync(OrgCtx o, CancellationToken ct)
        => Cached($"repoindex:{K(o.Ref.Id)}", TimeSpan.FromMinutes(30), async () =>
        {
            var repos = await client.OrgRepositoriesAsync(o.Ref.Name, o.Pat, ct);
            return await ParallelSelect<JsonElement, RepoIndex>(repos, MaxParallelPerOrg, async r =>
            {
                var id = r.Str("id") ?? "";
                var branch = r.Str("defaultBranch")?.Replace("refs/heads/", "");
                RepoIndex Make(string[] files, string? error, bool skipped, Dictionary<string, string>? blobs = null) => new(id, r.Str("name") ?? "",
                    r.Str("project", "id"), r.Str("project", "name") ?? "", branch, r.Str("webUrl"), files, error, skipped,
                    r.Long("size"), blobs);

                if (r.Bool("isDisabled") || branch is null) return [Make([], null, true)];
                try
                {
                    var items = (await client.RepoTreeAsync(o.Ref.Name, id, o.Pat, ct))
                        .Where(i => !i.Bool("isFolder") && i.Str("gitObjectType") != "tree" && i.Str("path") is not null)
                        .Take(MaxFilesPerRepo).ToList();
                    var blobs = items.Where(i => TechDetector.IsKeyFile(i.Str("path")!) && i.Str("objectId") is not null)
                        .Take(500).ToDictionary(i => i.Str("path")!, i => i.Str("objectId")!);
                    return [Make(items.Select(i => i.Str("path")!).ToArray(), null, false, blobs)];
                }
                catch (DevOpsException ex) { return [Make([], ex.Message, false)]; }
            }, ct);
        });

    /// <summary>
    /// Convierte patrones tipo glob separados por comas en regex. Sin "/" se compara con el nombre del fichero;
    /// con "/" con la ruta completa. Admite *, ** y ?.
    /// </summary>
    private static List<(System.Text.RegularExpressions.Regex Re, bool FullPath)> ParsePatterns(string pattern)
        => pattern.Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Take(10)
            .Select(p =>
            {
                var full = p.Contains('/');
                var body = System.Text.RegularExpressions.Regex.Escape(full ? "/" + p.TrimStart('/') : p)
                    .Replace(@"\*\*/", "(?:.*/)?").Replace(@"\*\*", ".*").Replace(@"\*", "[^/]*").Replace(@"\?", "[^/]");
                return (new System.Text.RegularExpressions.Regex($"^{body}$",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant,
                    TimeSpan.FromMilliseconds(200)), full);
            }).ToList();

    public async Task<FileSearchDto> SearchFilesAsync(Guid userId, Guid? orgId, string pattern, bool includeContent,
        bool refresh, CancellationToken ct)
    {
        var patterns = ParsePatterns(pattern);
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        if (refresh) foreach (var o in orgs) cache.Remove($"repoindex:{K(o.Ref.Id)}");

        var agg = await ForEachOrgAsync<OrgSearch>(orgs, async o =>
        {
            var index = await RepoIndexOfAsync(o, ct);
            var matches = new List<FileMatchDto>();
            foreach (var r in index.Where(r => !r.Skipped && r.Error is null))
                foreach (var path in r.Files)
                {
                    var name = path[(path.LastIndexOf('/') + 1)..];
                    if (!patterns.Any(p => p.Re.IsMatch(p.FullPath ? path : name))) continue;
                    var web = r.WebUrl is null ? null
                        : $"{r.WebUrl}?path={Uri.EscapeDataString(path)}&version=GB{Uri.EscapeDataString(r.Branch ?? "")}";
                    matches.Add(new FileMatchDto(o.Ref, r.ProjectId, r.ProjectName, r.Id, r.Name, r.Branch, path, web,
                        null, false, null));
                    if (matches.Count > MaxMatches) break;
                }
            return [new OrgSearch(matches, index.Count(r => !r.Skipped), index.Count(r => r.Skipped),
                index.Where(r => r.Error is not null).Select(r => $"{o.Ref.Label} / {r.ProjectName} / {r.Name}: {r.Error}").ToList())];
        });

        var all = agg.Items.SelectMany(x => x.Matches)
            .OrderBy(m => m.Org.Label).ThenBy(m => m.ProjectName).ThenBy(m => m.RepoName).ThenBy(m => m.Path).ToList();
        var truncated = all.Count > MaxMatches;
        if (truncated) all = all.Take(MaxMatches).ToList();

        // Contenido sólo para conjuntos pequeños (p. ej. todos los metadatos.json), cacheado por fichero.
        var contentSkipped = includeContent && all.Count > MaxContentFiles;
        if (includeContent && !contentSkipped && all.Count > 0)
        {
            var pats = orgs.ToDictionary(o => o.Ref.Id, o => o);
            all = (await ParallelSelect<FileMatchDto, FileMatchDto>(all, MaxParallelPerOrg, async m =>
            {
                var o = pats[m.Org.Id];
                try
                {
                    var text = await Cached($"file:{K(o.Ref.Id)}:{m.RepoId}:{m.Path}", TimeSpan.FromMinutes(30),
                        () => client.RepoFileAsync(o.Ref.Name, m.RepoId, m.Path, o.Pat, ct));
                    var cut = text.Length > MaxContentChars;
                    return [m with { Content = cut ? text[..MaxContentChars] : text, ContentTruncated = cut }];
                }
                catch (DevOpsException ex) { return [m with { ContentError = ex.Message }]; }
            }, ct)).OrderBy(m => m.Org.Label).ThenBy(m => m.ProjectName).ThenBy(m => m.RepoName).ThenBy(m => m.Path).ToList();
        }

        return new FileSearchDto(all, agg.Errors, agg.Items.Sum(x => x.Scanned), agg.Items.Sum(x => x.Skipped),
            agg.Items.SelectMany(x => x.RepoErrors).Take(50).ToList(), truncated, contentSkipped);
    }

    // ---------------------------------------------------------------- agentes

    private Task<List<AgentPoolDto>> PoolsOfAsync(OrgCtx o, CancellationToken ct)
        => Cached($"pools:{K(o.Ref.Id)}", TimeSpan.FromSeconds(15), async () =>
        {
            var pools = await client.PoolsAsync(o.Ref.Name, o.Pat, ct);
            var result = await ParallelSelect<JsonElement, AgentPoolDto>(pools, MaxParallelPerOrg, async p =>
            {
                var id = p.Int("id");
                var hosted = p.Bool("isHosted");
                var agentsTask = client.AgentsAsync(o.Ref.Name, id, o.Pat, ct);
                var jobsTask = client.ActiveJobRequestsAsync(o.Ref.Name, id, o.Pat, ct);
                List<JsonElement> agents, jobs;
                try { agents = await agentsTask; } catch (DevOpsException) { agents = new(); }
                try { jobs = await jobsTask; } catch (DevOpsException) { jobs = new(); }

                var jobDtos = jobs.Select(MapJob).Where(j => j.FinishTime is null && j.Result is null)
                    .OrderByDescending(j => j.State == "running").ThenBy(j => j.QueueTime).ToList();

                var agentDtos = agents.Select(a =>
                {
                    var assigned = a.Prop("assignedRequest");
                    return new AgentDto(a.Int("id"), a.Str("name") ?? "", a.Str("status") ?? "unknown",
                        a.Bool("enabled"), a.Str("version"), a.Str("osDescription"),
                        assigned is null ? null : MapJob(assigned.Value) with { AgentName = a.Str("name") },
                        a.Date("lastCompletedRequest", "finishTime"), a.Str("lastCompletedRequest", "result"));
                }).OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();

                return (IEnumerable<AgentPoolDto>)new[] { new AgentPoolDto(o.Ref, id, p.Str("name") ?? "", hosted, agentDtos, jobDtos) };
            }, ct);
            return result.OrderBy(p => p.IsHosted).ThenBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToList();
        });

    private static JobRequestDto MapJob(JsonElement j)
    {
        var assign = j.Date("assignTime");
        var finish = j.Date("finishTime");
        var state = finish is not null ? "completed" : assign is not null ? "running" : "queued";
        return new JobRequestDto(j.Long("requestId"), j.Str("planType"),
            j.Str("definition", "name"), j.Str("owner", "name"),
            j.Str("owner", "_links", "web", "href") ?? j.Str("definition", "_links", "web", "href"),
            j.Str("reservedAgent", "name"), j.Date("queueTime"), assign, finish, j.Str("result"), state,
            j.Str("scopeId"), j.Str("planType") == "Build" && j.Int("owner", "id") > 0 ? j.Int("owner", "id") : null);
    }

    public async Task<Aggregated<AgentPoolDto>> GetAgentsAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        return await ForEachOrgAsync<AgentPoolDto>(orgs, async o => await PoolsOfAsync(o, ct));
    }

    // ---------------------------------------------------------------- ejecuciones

    private static RunDto MapRun(OrgRef org, JsonElement b, HashSet<int>? yamlIds = null) => new(
        org, b.Str("project", "id"), b.Str("project", "name") ?? "", b.Int("id"), b.Str("buildNumber") ?? "",
        b.Int("definition", "id"), b.Str("definition", "name") ?? "",
        b.Str("status") ?? "", b.Str("result"), b.Date("queueTime"), b.Date("startTime"), b.Date("finishTime"),
        b.Str("sourceBranch"), b.Str("requestedFor", "displayName"), b.Str("reason"),
        b.Str("_links", "web", "href") ?? "",
        yamlIds is null || yamlIds.Contains(b.Int("definition", "id")) ? "yaml" : "classic");

    /// <summary>Tipo de cada definición de build (YAML o clásica), cacheado 30 min por proyecto.</summary>
    private async Task<HashSet<int>?> YamlIdsAsync(OrgCtx o, string project, CancellationToken ct)
    {
        try
        {
            return await Cached($"yamlids:{K(o.Ref.Id)}:{project}", TimeSpan.FromMinutes(30),
                () => client.YamlDefinitionIdsAsync(o.Ref.Name, project, o.Pat, ct));
        }
        catch (DevOpsException) { return null; }
    }

    /// <summary>Estado/resultado de un despliegue de release a partir de deploymentStatus + operationStatus.</summary>
    private static (string Status, string? Result) DeployState(string? ds, string? os) => ds switch
    {
        "succeeded" => ("completed", "succeeded"),
        "partiallySucceeded" => ("completed", "partiallySucceeded"),
        "failed" => ("completed", "failed"),
        _ => os switch
        {
            "gateFailed" => ("completed", "failed"),
            "canceled" or "phaseCanceled" or "rejected" => ("completed", "canceled"),
            "pending" or "manualInterventionPending" or "evaluatingGates" or "deferred" or "scheduled" => ("waitingApproval", null),
            "queued" or "queuedForAgent" or "queuedForPipeline" or "undefined" or null => ("notStarted", null),
            _ => ("inProgress", null),
        },
    };

    private static RunDto MapDeployment(OrgRef org, JsonElement d)
    {
        var (status, result) = DeployState(d.Str("deploymentStatus"), d.Str("operationStatus"));
        var env = d.Str("releaseEnvironment", "name");
        return new RunDto(org, d.Str("projectReference", "id"), d.Str("projectReference", "name") ?? "", d.Int("id"),
            d.Str("release", "name") ?? "", d.Int("releaseDefinition", "id"), d.Str("releaseDefinition", "name") ?? "",
            status, result, d.Date("queuedOn"), d.Date("startedOn"), status == "completed" ? d.Date("completedOn") : null,
            null, d.Str("requestedFor", "displayName"), d.Str("reason"),
            d.Str("release", "_links", "web", "href") ?? "", "release", d.Int("release", "id"), d.Int("releaseEnvironment", "id"), env);
    }

    /// <summary>Despliegues de releases de un proyecto; los errores (p. ej. sin permiso Release) se anotan aparte.</summary>
    private async Task<IEnumerable<RunDto>> DeploymentsOfAsync(OrgCtx o, ProjectDto p, int top, DateTime? since,
        ConcurrentDictionary<Guid, string> errors, CancellationToken ct)
    {
        try
        {
            var list = await client.DeploymentsAsync(o.Ref.Name, p.Name, o.Pat, ct, top, since);
            return list.Select(d => MapDeployment(o.Ref, d))
                .Select(r => string.IsNullOrEmpty(r.ProjectName) ? r with { ProjectId = p.Id, ProjectName = p.Name } : r).ToList();
        }
        catch (DevOpsException ex)
        {
            errors.TryAdd(o.Ref.Id, $"No se pudieron leer las releases (¿falta el permiso Release (Read) en el PAT?): {ex.Message}");
            return [];
        }
    }

    private static Aggregated<RunDto> WithReleaseErrors(Aggregated<RunDto> agg, List<OrgCtx> orgs, ConcurrentDictionary<Guid, string> errs)
        => errs.IsEmpty ? agg : agg with
        {
            Errors = agg.Errors.Concat(errs.Select(e => new OrgError(orgs.First(o => o.Ref.Id == e.Key).Ref, e.Value)))
                .OrderBy(e => e.Org.Name).ToList()
        };

    public async Task<Aggregated<RunDto>> GetRunsAsync(Guid userId, Guid? orgId, int perProject, CancellationToken ct)
    {
        perProject = Math.Clamp(perProject, 5, 100);
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        var relErrors = new ConcurrentDictionary<Guid, string>();
        var agg = await ForEachOrgAsync(orgs, o => Cached($"runs:{K(o.Ref.Id)}:{perProject}", TimeSpan.FromSeconds(20),
            async () =>
            {
                var projects = await ProjectsOfAsync(o, ct);
                var runs = await ParallelSelect(projects, MaxParallelPerOrg, async p =>
                {
                    var yaml = YamlIdsAsync(o, p.Name, ct);
                    var deps = DeploymentsOfAsync(o, p, perProject, null, relErrors, ct);
                    var raw = await client.BuildsAsync(o.Ref.Name, p.Name, o.Pat, ct, top: perProject);
                    var yamlIds = await yaml;
                    var builds = raw.Select(b => MapRun(o.Ref, b, yamlIds)).ToList();
                    return builds.Concat(await deps);
                }, ct);
                return (IEnumerable<RunDto>)runs;
            }));
        agg = WithReleaseErrors(agg, orgs, relErrors);
        return agg with { Items = agg.Items.OrderByDescending(r => r.QueueTime ?? r.StartTime).Take(1500).ToList() };
    }

    // ---------------------------------------------------------------- detalle de ejecución

    private const int DefaultTail = 80;

    public async Task<RunDetailsDto?> GetRunDetailsAsync(Guid userId, Guid orgId, string projectId, int buildId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var key = $"rundetail:{K(o.Ref.Id)}:{buildId}";
        if (cache.TryGetValue(key, out RunDetailsDto? hit) && hit is not null) return hit;

        var buildTask = client.BuildAsync(o.Ref.Name, projectId, buildId, o.Pat, ct);
        var timelineTask = client.TimelineAsync(o.Ref.Name, projectId, buildId, o.Pat, ct);
        var build = await buildTask;
        var records = await timelineTask;
        var run = MapRun(o.Ref, build);
        var completed = run.Status == "completed";

        // Errores de validación del YAML, etc. (fallos antes de que exista timeline).
        var buildIssues = build.Prop("validationResults") is { ValueKind: JsonValueKind.Array } vr
            ? vr.EnumerateArray().Where(v => v.Str("result") is "error" or "warning")
                .Select(v => new IssueDto(v.Str("result")!, v.Str("message") ?? "")).ToList()
            : new List<IssueDto>();

        var (stages, byId, parentOf) = BuildTree(records);
        var tasks = byId.Values.Where(n => n.Type == "Task").ToList();
        var countable = tasks.Where(t => t.Result is not "skipped").ToList();

        // Índice de logs (líneas por log) para pedir sólo la cola.
        Dictionary<int, int> lineCounts = new();
        try
        {
            lineCounts = (await client.BuildLogsAsync(o.Ref.Name, projectId, buildId, o.Pat, ct))
                .GroupBy(l => l.Int("id")).ToDictionary(g => g.Key, g => g.First().Int("lineCount"));
        }
        catch (DevOpsException) { /* sin índice: se descarga el log completo y se recorta */ }

        string PathOf(TimelineNodeDto n)
        {
            var parts = new List<string>();
            var cur = parentOf.GetValueOrDefault(n.Id);
            while (cur is not null)
            {
                if (cur.Type is "Stage" or "Job") parts.Insert(0, cur.Name);
                cur = parentOf.GetValueOrDefault(cur.Id);
            }
            return string.Join(" › ", parts);
        }

        async Task<(LogTailDto? Log, string? Note)> TailOf(TimelineNodeDto n)
        {
            if (n.LogId is not { } id) return (null, "El paso todavía no ha publicado log.");
            try { return (await TailAsync(o, projectId, buildId, id, DefaultTail, lineCounts.GetValueOrDefault(id), ct), null); }
            catch (DevOpsException ex) { return (null, ex.Message); }
        }

        // Paso(s) en curso: si su log aún no está disponible se muestra el del último paso terminado del mismo job.
        var current = new List<StepFocusDto>();
        foreach (var t in tasks.Where(t => t.State == "inProgress").OrderBy(t => t.StartTime).Take(4))
        {
            var (tail, note) = await TailOf(t);
            if (tail is null || tail.Lines.Count == 0)
            {
                var prev = parentOf.GetValueOrDefault(t.Id)?.Children
                    .Where(c => c.Type == "Task" && c.State == "completed" && c.LogId is not null)
                    .OrderByDescending(c => c.FinishTime).FirstOrDefault();
                if (prev is not null)
                {
                    var (pt, _) = await TailOf(prev);
                    if (pt is not null) { tail = pt; note = $"Log en vivo no disponible por API; se muestra el final del paso anterior: «{prev.Name}»."; }
                }
            }
            current.Add(new StepFocusDto(PathOf(t), t, tail, note));
        }

        // Pasos fallidos (tasks); si no hay ninguno pero un job ha fallado (timeout, agente perdido…), el job.
        var failedNodes = tasks.Where(t => t.Result == "failed").OrderBy(t => t.FinishTime).ToList();
        if (failedNodes.Count == 0)
            failedNodes = byId.Values.Where(n => n.Type == "Job" && n.Result is "failed" or "abandoned").ToList();
        var failures = new List<StepFocusDto>();
        foreach (var (f, i) in failedNodes.Take(6).Select((f, i) => (f, i)))
        {
            // Sólo se descargan automáticamente los 3 primeros; el resto bajo demanda.
            var (tail, note) = i < 3 ? await TailOf(f) : (null, null);
            failures.Add(new StepFocusDto(PathOf(f), f, tail, note));
        }

        var dto = new RunDetailsDto(run, stages, countable.Count, countable.Count(t => t.State == "completed"),
            current, failures, buildIssues);
        cache.Set(key, dto, completed ? TimeSpan.FromMinutes(10) : TimeSpan.FromSeconds(5));
        return dto;
    }

    public async Task<LogTailDto?> GetRunLogAsync(Guid userId, Guid orgId, string projectId, int buildId, int logId,
        int tail, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        tail = Math.Clamp(tail, 20, 2000);
        var lines = 0;
        try
        {
            lines = (await client.BuildLogsAsync(o.Ref.Name, projectId, buildId, o.Pat, ct))
                .Where(l => l.Int("id") == logId).Select(l => l.Int("lineCount")).FirstOrDefault();
        }
        catch (DevOpsException) { }
        return await TailAsync(o, projectId, buildId, logId, tail, lines, ct);
    }

    // ---------------------------------------------------------------- detalle de un despliegue de release

    private record ReleaseView(RunDto Run, List<TimelineNodeDto> Roots, List<TimelineNodeDto> Nodes,
        Dictionary<string, string> LogUrls, List<IssueDto> Issues);

    private static (string State, string? Result) ReleaseStepState(string? s) => s?.ToLowerInvariant() switch
    {
        "inprogress" or "cancelling" => ("inProgress", null),
        "success" or "succeeded" => ("completed", "succeeded"),
        "failure" or "failed" => ("completed", "failed"),
        "partiallysucceeded" => ("completed", "partiallySucceeded"),
        "canceled" => ("completed", "canceled"),
        "skipped" => ("completed", "skipped"),
        _ => ("pending", null),
    };

    private static List<IssueDto> ReleaseIssues(JsonElement e)
        => e.Prop("issues") is { ValueKind: JsonValueKind.Array } a
            ? a.EnumerateArray().Select(i => new IssueDto((i.Str("issueType") ?? "error").ToLowerInvariant(), i.Str("message") ?? ""))
                .Where(i => i.Message.Length > 0).Take(20).ToList()
            : [];

    /// <summary>Convierte el entorno de una release en el mismo modelo que el timeline de un build (fase → job → tarea).</summary>
    private static ReleaseView? ReadRelease(OrgRef org, JsonElement release, int environmentId)
    {
        if (release.Prop("environments") is not { ValueKind: JsonValueKind.Array } envs) return null;
        var envOpt = envs.EnumerateArray().Where(e => e.Int("id") == environmentId).Select(e => (JsonElement?)e).FirstOrDefault();
        if (envOpt is not { } env) return null;

        var step = env.Prop("deploySteps") is { ValueKind: JsonValueKind.Array } ds
            ? ds.EnumerateArray().OrderByDescending(d => d.Int("attempt")).Select(d => (JsonElement?)d).FirstOrDefault()
            : null;
        var (status, result) = step is { } st ? DeployState(st.Str("status"), st.Str("operationStatus")) : ("notStarted", null);

        var nodes = new List<TimelineNodeDto>();
        var logUrls = new Dictionary<string, string>();
        var roots = new List<TimelineNodeDto>();
        DateTime? first = null, last = null;
        if (step?.Prop("releaseDeployPhases") is { ValueKind: JsonValueKind.Array } phases)
            foreach (var ph in phases.EnumerateArray().OrderBy(p => p.Int("rank")))
            {
                var pid = $"p{ph.Int("id")}";
                var jobs = new List<TimelineNodeDto>();
                var jobIndex = 0;
                if (ph.Prop("deploymentJobs") is { ValueKind: JsonValueKind.Array } dj)
                    foreach (var j in dj.EnumerateArray())
                    {
                        var jid = $"{pid}-j{jobIndex++}";
                        var tasks = new List<TimelineNodeDto>();
                        if (j.Prop("tasks") is { ValueKind: JsonValueKind.Array } ts)
                            foreach (var t in ts.EnumerateArray().OrderBy(t => t.Int("rank")))
                            {
                                var tid = $"{jid}-t{t.Int("id")}";
                                var (tsState, tsResult) = ReleaseStepState(t.Str("status"));
                                var url = t.Str("logUrl");
                                if (!string.IsNullOrEmpty(url)) logUrls[tid] = url;
                                var issues = ReleaseIssues(t);
                                var node = new TimelineNodeDto(tid, "Task", t.Str("name") ?? "", tsState, tsResult,
                                    t.Date("startTime"), t.Date("finishTime"), null,
                                    issues.Count(i => i.Type == "error"), issues.Count(i => i.Type == "warning"),
                                    t.Str("agentName"), issues, [], string.IsNullOrEmpty(url) ? null : tid);
                                tasks.Add(node); nodes.Add(node);
                                if (node.StartTime is { } s0 && (first is null || s0 < first)) first = s0;
                                if (node.FinishTime is { } f0 && (last is null || f0 > last)) last = f0;
                            }
                        var job = j.Prop("job") ?? j;
                        var (jState, jResult) = ReleaseStepState(job.Str("status"));
                        var jIssues = ReleaseIssues(job);
                        var jobNode = new TimelineNodeDto(jid, "Job", job.Str("name") ?? "Agent job", jState, jResult,
                            job.Date("startTime"), job.Date("finishTime"), null, jIssues.Count(i => i.Type == "error"),
                            jIssues.Count(i => i.Type == "warning"), job.Str("agentName"), jIssues, tasks);
                        jobs.Add(jobNode); nodes.Add(jobNode);
                    }
                var (pState, pResult) = ReleaseStepState(ph.Str("status"));
                var phaseNode = new TimelineNodeDto(pid, "Stage", ph.Str("name") ?? "Fase", pState, pResult,
                    ph.Date("startedOn") ?? jobs.Select(j => j.StartTime).Min(), jobs.Select(j => j.FinishTime).Max(), null, 0, 0,
                    null, [], jobs);
                roots.Add(phaseNode); nodes.Add(phaseNode);
            }

        // Aprobaciones pendientes: suelen ser el motivo de que un despliegue "no avance".
        var issuesTop = new List<IssueDto>();
        foreach (var kind in new[] { ("preDeployApprovals", "antes"), ("postDeployApprovals", "después") })
            if (env.Prop(kind.Item1) is { ValueKind: JsonValueKind.Array } ap)
            {
                var pending = ap.EnumerateArray().Where(a => a.Str("status") == "pending" && !a.Bool("isAutomated"))
                    .Select(a => a.Str("approver", "displayName")).Where(n => n is not null).Distinct().ToList();
                if (pending.Count > 0)
                    issuesTop.Add(new IssueDto("info", $"Pendiente de aprobación ({kind.Item2} del despliegue) por: {string.Join(", ", pending)}"));
            }

        var web = release.Str("_links", "web", "href") ?? "";
        var run = new RunDto(org, release.Str("projectReference", "id"), release.Str("projectReference", "name") ?? "",
            step?.Int("deploymentId") ?? 0, release.Str("name") ?? "", release.Int("releaseDefinition", "id"),
            release.Str("releaseDefinition", "name") ?? "", status, result, step?.Date("queuedOn"), first,
            status == "completed" ? last ?? step?.Date("lastModifiedOn") : null, null,
            step?.Str("requestedFor", "displayName") ?? release.Str("createdBy", "displayName"), step?.Str("reason"),
            web.Length > 0 ? $"{web}&environmentId={environmentId}" : web, "release", release.Int("id"), environmentId, env.Str("name"));
        return new ReleaseView(run, roots, nodes, logUrls, issuesTop);
    }

    private Task<JsonElement> ReleaseRawAsync(OrgCtx o, string projectId, int releaseId, CancellationToken ct)
        => Cached($"relraw:{K(o.Ref.Id)}:{releaseId}", TimeSpan.FromSeconds(4),
            () => client.ReleaseAsync(o.Ref.Name, projectId, releaseId, o.Pat, ct));

    public async Task<RunDetailsDto?> GetReleaseDetailsAsync(Guid userId, Guid orgId, string projectId, int releaseId,
        int environmentId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var key = $"reldetail:{K(o.Ref.Id)}:{releaseId}:{environmentId}";
        if (cache.TryGetValue(key, out RunDetailsDto? hit) && hit is not null) return hit;

        var view = ReadRelease(o.Ref, await ReleaseRawAsync(o, projectId, releaseId, ct), environmentId);
        if (view is null) return null;
        var parentOf = new Dictionary<string, TimelineNodeDto>();
        foreach (var n in view.Nodes) foreach (var c in n.Children) parentOf[c.Id] = n;
        string PathOf(TimelineNodeDto n)
        {
            var parts = new List<string>();
            for (var p = parentOf.GetValueOrDefault(n.Id); p is not null; p = parentOf.GetValueOrDefault(p.Id)) parts.Insert(0, p.Name);
            return string.Join(" › ", parts);
        }
        async Task<(LogTailDto?, string?)> TailOf(TimelineNodeDto n)
        {
            if (n.LogKey is null || !view.LogUrls.TryGetValue(n.LogKey, out var url)) return (null, "El paso todavía no ha publicado log.");
            try { return (await ReleaseTailAsync(o, url, DefaultTail, ct), null); }
            catch (DevOpsException ex) { return (null, ex.Message); }
        }

        var tasks = view.Nodes.Where(n => n.Type == "Task").ToList();
        var current = new List<StepFocusDto>();
        foreach (var t in tasks.Where(t => t.State == "inProgress").Take(4))
        {
            var (tail, note) = await TailOf(t);
            current.Add(new StepFocusDto(PathOf(t), t, tail, tail is null ? note : null));
        }
        var failed = tasks.Where(t => t.Result == "failed").ToList();
        if (failed.Count == 0) failed = view.Nodes.Where(n => n.Type == "Job" && n.Result == "failed").ToList();
        var failures = new List<StepFocusDto>();
        foreach (var (f, i) in failed.Take(6).Select((f, i) => (f, i)))
        {
            var (tail, note) = i < 3 ? await TailOf(f) : (null, null);
            failures.Add(new StepFocusDto(PathOf(f), f, tail, note));
        }
        var countable = tasks.Where(t => t.Result is not "skipped").ToList();
        var dto = new RunDetailsDto(view.Run, view.Roots, countable.Count, countable.Count(t => t.State == "completed"),
            current, failures, view.Issues);
        cache.Set(key, dto, view.Run.Status == "completed" ? TimeSpan.FromMinutes(10) : TimeSpan.FromSeconds(5));
        return dto;
    }

    public async Task<LogTailDto?> GetReleaseLogAsync(Guid userId, Guid orgId, string projectId, int releaseId,
        int environmentId, string logKey, int tail, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var view = ReadRelease(o.Ref, await ReleaseRawAsync(o, projectId, releaseId, ct), environmentId);
        if (view is null || !view.LogUrls.TryGetValue(logKey, out var url)) return null;
        return await ReleaseTailAsync(o, url, Math.Clamp(tail, 20, 2000), ct);
    }

    private async Task<LogTailDto> ReleaseTailAsync(OrgCtx o, string url, int tail, CancellationToken ct)
    {
        var all = SplitLines(await client.ReleaseLogAsync(o.Ref.Name, url, o.Pat, ct));
        var start = Math.Max(1, all.Count - tail + 1);
        return new LogTailDto(0, all.Count, start, all.Skip(start - 1).ToList());
    }

    private async Task<LogTailDto> TailAsync(OrgCtx o, string projectId, int buildId, int logId, int tail, int lineCount,
        CancellationToken ct)
    {
        int start;
        List<string> lines;
        if (lineCount > 0)
        {
            start = Math.Max(1, lineCount - tail + 1);
            var text = await client.BuildLogTextAsync(o.Ref.Name, projectId, buildId, logId, start, lineCount, o.Pat, ct);
            lines = SplitLines(text);
        }
        else
        {
            var all = SplitLines(await client.BuildLogTextAsync(o.Ref.Name, projectId, buildId, logId, null, null, o.Pat, ct));
            lineCount = all.Count;
            start = Math.Max(1, all.Count - tail + 1);
            lines = all.Skip(start - 1).ToList();
        }
        return new LogTailDto(logId, Math.Max(lineCount, lines.Count), start, lines);
    }

    private static List<string> SplitLines(string text)
    {
        var lines = text.Replace("\r\n", "\n").Split('\n').ToList();
        if (lines.Count > 0 && lines[^1].Length == 0) lines.RemoveAt(lines.Count - 1);
        return lines.Select(l => l.Length > 2000 ? l[..2000] + " …" : l).ToList();
    }

    /// <summary>
    /// Convierte los registros planos del timeline en árbol Stage → Job → Task. Los "Phase" se aplanan
    /// (sus jobs cuelgan del stage) y se descartan checkpoints internos.
    /// </summary>
    private static (List<TimelineNodeDto> Roots, Dictionary<string, TimelineNodeDto> ById, Dictionary<string, TimelineNodeDto?> ParentOf)
        BuildTree(List<JsonElement> records)
    {
        var raw = records.Where(r => r.Str("id") is not null).ToDictionary(r => r.Str("id")!, r => r);
        var kids = raw.Values.ToLookup(r => r.Str("parentId") ?? "");
        var byId = new Dictionary<string, TimelineNodeDto>();
        var parentOf = new Dictionary<string, TimelineNodeDto?>();
        string[] keep = ["Stage", "Phase", "Job", "Task"];

        List<TimelineNodeDto> Build(string parentKey)
        {
            var list = new List<TimelineNodeDto>();
            foreach (var r in kids[parentKey].OrderBy(r => r.Int("order")).ThenBy(r => r.Date("startTime")))
            {
                var type = r.Str("type") ?? "";
                if (!keep.Contains(type)) continue;
                var id = r.Str("id")!;
                var children = Build(id);
                if (type == "Phase") { list.AddRange(children); continue; }
                var issues = r.Prop("issues") is { ValueKind: JsonValueKind.Array } iss
                    ? iss.EnumerateArray().Select(i => new IssueDto(i.Str("type") ?? "error", i.Str("message") ?? ""))
                        .Where(i => i.Message.Length > 0).Take(20).ToList()
                    : new List<IssueDto>();
                var node = new TimelineNodeDto(id, type, r.Str("name") ?? "", r.Str("state") ?? "pending", r.Str("result"),
                    r.Date("startTime"), r.Date("finishTime"), r.Prop("log", "id") is not null ? r.Int("log", "id") : null,
                    r.Int("errorCount"), r.Int("warningCount"), r.Str("workerName"), issues, children);
                byId[id] = node;
                foreach (var c in children) parentOf[c.Id] = node;
                list.Add(node);
            }
            return list;
        }

        var roots = Build("");
        foreach (var r in roots) parentOf[r.Id] = null;
        return (roots, byId, parentOf);
    }

    // ---------------------------------------------------------------- analíticas

    /// <summary>Resuelve una zona horaria IANA (la del navegador); si no es válida, UTC.</summary>
    private static TimeZoneInfo ResolveTz(string? tz)
    {
        if (string.IsNullOrWhiteSpace(tz)) return TimeZoneInfo.Utc;
        try { return TimeZoneInfo.FindSystemTimeZoneById(tz); }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException) { return TimeZoneInfo.Utc; }
    }

    public async Task<AnalyticsDto> GetAnalyticsAsync(Guid userId, Guid? orgId, int days, string? tz, CancellationToken ct)
    {
        days = Math.Clamp(days, 1, 180);
        var zone = ResolveTz(tz);
        DateTime Local(DateTime utc) => TimeZoneInfo.ConvertTimeFromUtc(utc, zone);

        var todayLocal = Local(DateTime.UtcNow).Date;
        var sinceLocal = todayLocal.AddDays(-(days - 1));
        // Se pide un día de margen en UTC y luego se filtra por fecha local.
        var fetchSince = DateTime.UtcNow.Date.AddDays(-days);

        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        var relErrors = new ConcurrentDictionary<Guid, string>();
        var agg = await ForEachOrgAsync(orgs, o => Cached($"analytics:{K(o.Ref.Id)}:{days}", TimeSpan.FromMinutes(2),
            async () =>
            {
                var projects = await ProjectsOfAsync(o, ct);
                var runs = await ParallelSelect(projects, MaxParallelPerOrg, async p =>
                {
                    var yaml = YamlIdsAsync(o, p.Name, ct);
                    var deps = DeploymentsOfAsync(o, p, 2000, fetchSince, relErrors, ct);
                    var raw = await client.BuildsAsync(o.Ref.Name, p.Name, o.Pat, ct, top: 2000, minTime: fetchSince,
                        statusFilter: "completed");
                    var yamlIds = await yaml;
                    var builds = raw.Select(b => MapRun(o.Ref, b, yamlIds)).ToList();
                    return builds.Concat((await deps).Where(d => d.Status == "completed"));
                }, ct);
                return (IEnumerable<RunDto>)runs;
            }));
        agg = WithReleaseErrors(agg, orgs, relErrors);

        static DateTime? When(RunDto r) => r.FinishTime ?? r.StartTime ?? r.QueueTime;
        var runs = agg.Items.Where(r => When(r) is { } w && Local(w).Date >= sinceLocal).ToList();

        static bool IsFail(RunDto r) => r.Result == "failed";
        static bool IsOk(RunDto r) => r.Result == "succeeded";
        static double Dur(RunDto r) => r.StartTime is { } s && r.FinishTime is { } f ? (f - s).TotalMinutes : 0;
        static double Queue(RunDto r) => r.QueueTime is { } q && r.StartTime is { } s && s > q ? (s - q).TotalMinutes : 0;
        static double Rate(int ok, int total) => total == 0 ? 0 : Math.Round(100.0 * ok / total, 1);
        static double Avg(IEnumerable<double> xs) { var l = xs.Where(x => x > 0).ToList(); return l.Count == 0 ? 0 : Math.Round(l.Average(), 1); }

        var byOrg = runs.GroupBy(r => r.Org.Id).Select(g =>
        {
            var t = g.Count(); var ok = g.Count(IsOk);
            return new OrgStatDto(g.First().Org, t, ok, g.Count(IsFail), Rate(ok, t));
        }).OrderBy(x => x.Org.Label).ToList();

        var runsByDay = runs.ToLookup(r => Local(When(r)!.Value).Date);
        var byDay = Enumerable.Range(0, days).Select(i => sinceLocal.AddDays(i)).Select(d =>
        {
            var dayRuns = runsByDay[d].ToList();
            return new DayStatDto(d.ToString("yyyy-MM-dd"), dayRuns.Count(IsOk), dayRuns.Count(IsFail),
                dayRuns.Count(r => !IsOk(r) && !IsFail(r)), Avg(dayRuns.Select(Dur)), Avg(dayRuns.Select(Queue)));
        }).ToList();

        // Mapa de calor día de la semana (lunes = 0) x hora local de inicio.
        var heat = new int[7][];
        var heatFail = new int[7][];
        for (var i = 0; i < 7; i++) { heat[i] = new int[24]; heatFail[i] = new int[24]; }
        foreach (var r in runs)
        {
            var t = Local((r.StartTime ?? r.QueueTime ?? r.FinishTime)!.Value);
            var dow = ((int)t.DayOfWeek + 6) % 7;
            heat[dow][t.Hour]++;
            if (IsFail(r)) heatFail[dow][t.Hour]++;
        }

        // Releases: una "pipeline" por definición + entorno (DEV, PRE, PRO… se comportan distinto).
        var byPipeline = runs.GroupBy(r => (r.Org.Id, r.ProjectName, r.Kind == "release", r.DefinitionId, r.EnvironmentName)).Select(g =>
        {
            var last = g.OrderByDescending(r => r.FinishTime).First();
            var t = g.Count(); var f = g.Count(IsFail);
            var name = last.Kind == "release" && last.EnvironmentName is not null ? $"{last.DefinitionName} › {last.EnvironmentName}" : last.DefinitionName;
            return new PipelineStatDto(last.Org, last.ProjectId, last.ProjectName, last.DefinitionId, name, t, f,
                t == 0 ? 0 : Math.Round(100.0 * f / t, 1), Avg(g.Select(Dur)), Avg(g.Select(Queue)),
                last.Result, last.FinishTime, last.Url, last.RequestedFor, last.Kind == "release" ? null : last.Id,
                last.Kind, last.ReleaseId, last.EnvironmentId);
        }).ToList();

        var byProject = runs.GroupBy(r => (r.Org.Id, r.ProjectName)).Select(g =>
        {
            var t = g.Count(); var ok = g.Count(IsOk);
            return new ProjectStatDto(g.First().Org, g.First().ProjectId, g.Key.ProjectName, t, ok, g.Count(IsFail), Rate(ok, t));
        }).OrderByDescending(p => p.Total).ToList();

        var total = runs.Count;
        var okCount = runs.Count(IsOk);

        return new AnalyticsDto(days, total, okCount, runs.Count(IsFail),
            runs.Count(r => r.Result == "partiallySucceeded"), runs.Count(r => r.Result == "canceled"),
            Rate(okCount, total), Avg(runs.Select(Dur)), Avg(runs.Select(Queue)),
            byOrg, byDay, heat, heatFail,
            byPipeline.Where(p => p.Failed > 0).OrderByDescending(p => p.Failed).ThenByDescending(p => p.FailureRate).Take(15).ToList(),
            byPipeline.Where(p => p.LastResult == "failed").OrderByDescending(p => p.LastRun).ToList(),
            byPipeline.OrderByDescending(p => p.Runs).Take(10).ToList(),
            byPipeline.Where(p => p.Runs >= 2).OrderByDescending(p => p.AvgDurationMinutes).Take(10).ToList(),
            byProject.Take(15).ToList(),
            runs.Where(IsFail).OrderByDescending(r => r.FinishTime).Take(50).ToList(),
            agg.Errors);
    }

    // ---------------------------------------------------------------- administradores de proyecto

    public async Task<List<ProjectAdminDto>?> GetProjectAdminsAsync(Guid userId, Guid orgId, string projectId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        return await Cached($"admins:{K(o.Ref.Id)}:{projectId}", TimeSpan.FromMinutes(30), async () =>
        {
            var scope = await client.ScopeDescriptorAsync(o.Ref.Name, projectId, o.Pat, ct);
            if (scope is null) return new List<ProjectAdminDto>();
            var groups = await client.GroupsInScopeAsync(o.Ref.Name, scope, o.Pat, ct);
            var root = groups.Where(g =>
                (g.Str("principalName") ?? "").EndsWith(@"\Project Administrators", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(g.Str("displayName"), "Project Administrators", StringComparison.OrdinalIgnoreCase))
                .Select(g => g.Str("descriptor")).FirstOrDefault();
            if (root is null) return new List<ProjectAdminDto>();

            var result = new Dictionary<string, ProjectAdminDto>();
            var visited = new HashSet<string> { root };
            var queue = new Queue<(string Group, string? Via, int Depth)>();
            queue.Enqueue((root, (string?)null, 0));
            while (queue.Count > 0 && result.Count < 200)
            {
                var (group, via, depth) = queue.Dequeue();
                var members = (await client.MembershipsDownAsync(o.Ref.Name, group, o.Pat, ct)).Where(visited.Add).ToList();
                if (members.Count == 0) continue;
                var subjects = await client.SubjectLookupAsync(o.Ref.Name, members, o.Pat, ct);
                foreach (var (desc, s) in subjects)
                {
                    var kind = s.Str("subjectKind") ?? "";
                    var name = s.Str("displayName") ?? s.Str("principalName") ?? desc;
                    if (kind == "group")
                    {
                        // Los grupos de Entra ID no se pueden expandir desde Azure DevOps: se muestran como grupo.
                        if (depth < 2 && desc.StartsWith("vssgp.", StringComparison.OrdinalIgnoreCase))
                            queue.Enqueue((desc, name, depth + 1));
                        else
                            result.TryAdd(desc, new ProjectAdminDto(name, null, s.Str("principalName"), "group", via));
                    }
                    else if (!desc.StartsWith("svc.", StringComparison.OrdinalIgnoreCase))
                    {
                        result.TryAdd(desc, new ProjectAdminDto(name, s.Str("mailAddress"), s.Str("principalName"), "user", via));
                    }
                }
            }
            return result.Values.OrderBy(a => a.Kind == "group").ThenBy(a => a.DisplayName, StringComparer.OrdinalIgnoreCase).ToList();
        });
    }

    // ---------------------------------------------------------------- usuarios

    private static DevOpsUserDto MapUser(OrgRef org, JsonElement e) => new(
        org, e.Str("id") ?? "", e.Str("user", "displayName") ?? "", e.Str("user", "mailAddress"),
        e.Str("user", "principalName"), e.Str("user", "origin"),
        e.Str("accessLevel", "licenseDisplayName") ?? e.Str("accessLevel", "accountLicenseType"),
        e.Str("accessLevel", "status"), e.Date("lastAccessedDate"), e.Date("dateCreated"),
        e.Str("user", "descriptor"));

    public async Task<Aggregated<DevOpsUserDto>> GetUsersAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, orgId, ct);
        return await ForEachOrgAsync<DevOpsUserDto>(orgs, async o => await UsersOfAsync(o, ct));
    }

    private Task<List<DevOpsUserDto>> UsersOfAsync(OrgCtx o, CancellationToken ct)
        => Cached($"users:{K(o.Ref.Id)}", TimeSpan.FromMinutes(5),
            async () => (await client.UserEntitlementsAsync(o.Ref.Name, o.Pat, ct))
                .Select(e => MapUser(o.Ref, e))
                .OrderBy(u => u.DisplayName, StringComparer.OrdinalIgnoreCase).ToList());

    private record GroupInfo(string Descriptor, string DisplayName, string? PrincipalName, string? Description,
        string? Domain, string? ProjectName);

    public async Task<UserDetailDto?> GetUserDetailAsync(Guid userId, Guid orgId, string devOpsUserId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var warnings = new List<string>();

        var ent = await client.UserEntitlementAsync(o.Ref.Name, devOpsUserId, o.Pat, ct);
        var user = MapUser(o.Ref, ent);

        // 1) Entitlements de proyecto (nivel de acceso por proyecto según licenciamiento).
        var projects = new Dictionary<string, ProjectAccessDto>(StringComparer.OrdinalIgnoreCase);
        if (ent.Prop("projectEntitlements") is { ValueKind: JsonValueKind.Array } pe)
        {
            foreach (var p in pe.EnumerateArray())
            {
                var name = p.Str("projectRef", "name") ?? "(desconocido)";
                projects[name] = new ProjectAccessDto(p.Str("projectRef", "id"), name,
                    p.Str("group", "displayName") ?? p.Str("group", "groupType"),
                    p.Str("assignmentSource"), new List<GroupDto>());
            }
        }

        // 2) Pertenencia a grupos de seguridad (directa y heredada) vía Graph.
        var orgGroups = new List<GroupDto>();
        if (!string.IsNullOrEmpty(user.Descriptor))
        {
            try
            {
                var visited = new HashSet<string>();
                var queue = new Queue<(string Desc, bool Direct, string? Via, int Depth)>();
                foreach (var d in await client.MembershipsUpAsync(o.Ref.Name, user.Descriptor, o.Pat, ct))
                    queue.Enqueue((d, true, null, 0));

                while (queue.Count > 0 && visited.Count < 250)
                {
                    var (desc, direct, via, depth) = queue.Dequeue();
                    if (!visited.Add(desc)) continue;
                    var g = await GroupInfoAsync(o, desc, ct);
                    if (g is null) continue;
                    var dto = new GroupDto(g.Descriptor, g.DisplayName, g.PrincipalName, g.Description, direct, via);

                    if (g.ProjectName is not null)
                    {
                        if (!projects.TryGetValue(g.ProjectName, out var pa))
                            projects[g.ProjectName] = pa = new ProjectAccessDto(null, g.ProjectName, null, null, new List<GroupDto>());
                        pa.Groups.Add(dto);
                    }
                    else orgGroups.Add(dto);

                    if (depth < 4)
                        foreach (var parent in await ParentsAsync(o, desc, ct))
                            queue.Enqueue((parent, false, g.DisplayName, depth + 1));
                }
            }
            catch (DevOpsException ex)
            {
                warnings.Add("No se pudieron leer los grupos de seguridad (¿el PAT tiene scope Graph/Identity Read?): " + ex.Message);
            }
        }
        else warnings.Add("El usuario no tiene descriptor Graph; sólo se muestran los entitlements de proyecto.");

        return new UserDetailDto(user,
            projects.Values.OrderBy(p => p.ProjectName, StringComparer.OrdinalIgnoreCase).ToList(),
            orgGroups.OrderBy(g => g.DisplayName).ToList(), warnings);
    }

    private Task<List<string>> ParentsAsync(OrgCtx o, string desc, CancellationToken ct)
        => Cached($"parents:{K(o.Ref.Id)}:{desc}", TimeSpan.FromMinutes(10),
            () => client.MembershipsUpAsync(o.Ref.Name, desc, o.Pat, ct));

    private Task<GroupInfo?> GroupInfoAsync(OrgCtx o, string desc, CancellationToken ct)
        => Cached<GroupInfo?>($"group:{K(o.Ref.Id)}:{desc}", TimeSpan.FromMinutes(10), async () =>
        {
            try
            {
                var g = await client.GroupAsync(o.Ref.Name, desc, o.Pat, ct);
                var principal = g.Str("principalName");
                var domain = g.Str("domain");
                string? project = null;
                if (domain?.Contains("TeamProject", StringComparison.OrdinalIgnoreCase) == true &&
                    principal is not null && principal.StartsWith('[') && principal.IndexOf(']') > 1)
                    project = principal[1..principal.IndexOf(']')];
                return new GroupInfo(desc, g.Str("displayName") ?? principal ?? desc, principal,
                    g.Str("description"), domain, project);
            }
            catch (DevOpsException) { return null; }
        });

    // ---------------------------------------------------------------- overview

    public async Task<OverviewDto> GetOverviewAsync(Guid userId, CancellationToken ct)
    {
        var orgs = await LoadOrgsAsync(userId, null, ct);
        var rows = await Task.WhenAll(orgs.Select(async o =>
        {
            try
            {
                var projectsTask = ProjectsOfAsync(o, ct);
                var poolsTask = PoolsOfAsync(o, ct);
                var projects = await projectsTask;
                var pools = await poolsTask;
                var agents = pools.Where(p => !p.IsHosted).SelectMany(p => p.Agents).ToList();
                var jobs = pools.SelectMany(p => p.Jobs).ToList();
                return new OrgOverviewDto(o.Ref, true, null, projects.Count,
                    agents.Count(a => a.Status == "online"), agents.Count(a => a.Status != "online"),
                    agents.Count(a => a.CurrentJob is not null),
                    jobs.Count(j => j.State == "running"), jobs.Count(j => j.State == "queued"), o.Entity.PatExpiresAt);
            }
            catch (Exception ex) when (ex is DevOpsException or HttpRequestException or TaskCanceledException)
            {
                return new OrgOverviewDto(o.Ref, false, ex.Message, 0, 0, 0, 0, 0, 0, o.Entity.PatExpiresAt);
            }
        }));
        return new OverviewDto(rows.ToList());
    }
}
