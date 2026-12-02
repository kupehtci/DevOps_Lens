using System.Net;
using System.Text.Json;
using AdoLens.Api.Models;

namespace AdoLens.Api.Services;

/// <summary>Crear releases clásicas, desplegar un entorno y cancelar su despliegue.</summary>
public partial class DevOpsService
{
    private static DevOpsException FriendlyRelease(DevOpsException ex, string action) => ex.Status == HttpStatusCode.Forbidden
        ? new DevOpsException($"Sin permiso para {action}: el PAT necesita Release (Read, write, execute & manage) y su dueño permiso para crear releases / gestionar despliegues en esta definición.", ex.Status)
        : ex;

    /// <summary>Cómo arranca cada entorno: al crear la release, tras otros entornos o sólo a mano.</summary>
    private static (string Trigger, List<string> After) EnvTrigger(JsonElement env)
    {
        var after = new List<string>();
        var onRelease = false;
        if (env.Prop("conditions") is { ValueKind: JsonValueKind.Array } cs)
            foreach (var c in cs.EnumerateArray())
            {
                var type = c.Prop("conditionType") is { } t ? (t.ValueKind == JsonValueKind.Number ? t.GetInt32().ToString() : t.GetString()) : null;
                if (type is "event" or "1" && c.Str("name") == "ReleaseStarted") onRelease = true;
                else if (type is "environmentState" or "2" && c.Str("name") is { } n) after.Add(n);
            }
        return (onRelease ? "release" : after.Count > 0 ? "after" : "manual", after);
    }

    private static List<ReleaseInstanceEnvDto> InstanceEnvs(JsonElement r)
        => r.Prop("environments") is { ValueKind: JsonValueKind.Array } ea
            ? ea.EnumerateArray().OrderBy(e => e.Int("rank")).Select(e => new ReleaseInstanceEnvDto(e.Int("id"),
                e.Int("definitionEnvironmentId"), e.Str("name") ?? "", e.Str("status") ?? "notStarted")).ToList()
            : [];

    private static ReleaseArtifactVersionDto? Version(JsonElement? v)
        => v is { ValueKind: JsonValueKind.Object } x && x.Str("id") is { Length: > 0 } id
            ? new ReleaseArtifactVersionDto(id, x.Str("name") ?? id, x.Str("sourceBranch")?.Replace("refs/heads/", "")) : null;

    private async Task<List<ReleaseLaunchArtifactDto>> ArtifactVersionsAsync(OrgCtx o, string projectId, JsonElement def, CancellationToken ct)
    {
        var meta = def.Prop("artifacts") is { ValueKind: JsonValueKind.Array } aa
            ? aa.EnumerateArray().ToDictionary(a => a.Str("alias") ?? "", a => a) : [];
        var res = new List<ReleaseLaunchArtifactDto>();
        if (meta.Count == 0) return res;
        var body = await client.ReleaseArtifactVersionsAsync(o.Ref.Name, projectId, def.Int("id"), o.Pat, ct);
        if (body.Prop("artifactVersions") is { ValueKind: JsonValueKind.Array } av)
            foreach (var a in av.EnumerateArray())
            {
                var alias = a.Str("alias") ?? "";
                meta.TryGetValue(alias, out var m);
                var versions = a.Prop("versions") is { ValueKind: JsonValueKind.Array } vs
                    ? vs.EnumerateArray().Select(v => Version(v)).OfType<ReleaseArtifactVersionDto>().Take(30).ToList() : [];
                res.Add(new ReleaseLaunchArtifactDto(alias, m.ValueKind == JsonValueKind.Object ? m.Str("type") ?? "" : "",
                    m.ValueKind == JsonValueKind.Object && m.Bool("isPrimary"),
                    m.ValueKind == JsonValueKind.Object ? m.Str("definitionReference", "definition", "name") : null,
                    Version(a.Prop("defaultVersion")), versions, a.Str("errorMessage")));
            }
        return res.OrderByDescending(a => a.IsPrimary).ThenBy(a => a.Alias).ToList();
    }

    public async Task<ReleaseLaunchInfoDto?> GetReleaseLaunchInfoAsync(Guid userId, Guid orgId, string projectId, int definitionId,
        CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        JsonElement d;
        try { d = await client.ReleaseDefinitionAsync(o.Ref.Name, projectId, definitionId, o.Pat, ct); }
        catch (DevOpsException ex) { throw FriendlyRelease(ex, "leer la definición de release"); }
        var warnings = new List<string>();

        var envs = d.Prop("environments") is { ValueKind: JsonValueKind.Array } ea
            ? ea.EnumerateArray().OrderBy(e => e.Int("rank")).Select(e =>
            {
                var (trigger, after) = EnvTrigger(e);
                return new ReleaseLaunchEnvDto(e.Int("id"), e.Str("name") ?? "", e.Int("rank"), trigger, after);
            }).ToList()
            : [];

        var variables = new List<QueueVariableDto>();
        if (d.Prop("variables") is { ValueKind: JsonValueKind.Object } vars)
            foreach (var v in vars.EnumerateObject())
                if (v.Value.Bool("allowOverride"))
                    variables.Add(new QueueVariableDto(v.Name, v.Value.Bool("isSecret") ? null : v.Value.Str("value"), v.Value.Bool("isSecret")));

        var artifactsT = ArtifactVersionsAsync(o, projectId, d, ct);
        var recentT = client.ReleasesOfDefinitionAsync(o.Ref.Name, projectId, definitionId, o.Pat, ct);
        List<ReleaseLaunchArtifactDto> artifacts = [];
        try { artifacts = await artifactsT; }
        catch (DevOpsException ex) { warnings.Add("No se pudieron leer las versiones de los artefactos; se usarán las de por defecto: " + ex.Message); }
        List<ReleaseInstanceDto> recent = [];
        try
        {
            recent = (await recentT).Select(r => new ReleaseInstanceDto(r.Int("id"), r.Str("name") ?? "", r.Date("createdOn"),
                r.Str("createdBy", "displayName"), InstanceEnvs(r))).ToList();
        }
        catch (DevOpsException ex) { warnings.Add("No se pudieron leer las releases recientes: " + ex.Message); }

        return new ReleaseLaunchInfoDto(definitionId, d.Str("name") ?? "", envs, artifacts,
            variables.OrderBy(v => v.Name).ToList(), recent, warnings);
    }

    public async Task<ReleaseCreateResultDto?> CreateReleaseAsync(Guid userId, Guid orgId, string projectId, int definitionId,
        ReleaseCreateRequest req, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var variables = Clean(req.Variables, "variable");
        var description = string.IsNullOrWhiteSpace(req.Description) ? null : req.Description.Trim();
        if (description?.Length > 500) throw new ArgumentException("Descripción demasiado larga.");
        var chosen = req.Artifacts?.Where(kv => !string.IsNullOrWhiteSpace(kv.Value)).ToDictionary(kv => kv.Key, kv => kv.Value.Trim()) ?? [];

        try
        {
            var def = await client.ReleaseDefinitionAsync(o.Ref.Name, projectId, definitionId, o.Pat, ct);
            var defEnvIds = def.Prop("environments") is { ValueKind: JsonValueKind.Array } dea
                ? dea.EnumerateArray().Select(e => e.Int("id")).ToHashSet() : [];
            var deploy = (req.DeployEnvironments ?? []).Distinct().ToList();
            if (deploy.Any(id => !defEnvIds.Contains(id))) throw new ArgumentException("Entorno no válido.");

            // Si se elige alguna versión, se mandan todos los artefactos (los no elegidos con su versión por defecto).
            List<(string, string, string)>? artifacts = null;
            if (chosen.Count > 0)
            {
                var info = await ArtifactVersionsAsync(o, projectId, def, ct);
                artifacts = [];
                foreach (var a in info)
                {
                    ReleaseArtifactVersionDto? v = chosen.TryGetValue(a.Alias, out var id)
                        ? a.Versions.FirstOrDefault(x => x.Id == id) ?? new ReleaseArtifactVersionDto(id, id, null)
                        : a.DefaultVersion;
                    if (v is null) throw new ArgumentException($"Elige una versión para el artefacto {a.Alias}: no tiene versión por defecto.");
                    artifacts.Add((a.Alias, v.Id, v.Name));
                }
                if (chosen.Keys.Any(k => info.All(a => a.Alias != k))) throw new ArgumentException("Artefacto no válido.");
            }

            var rel = await client.CreateReleaseAsync(o.Ref.Name, projectId, definitionId, description, artifacts, variables, o.Pat, ct);
            var releaseId = rel.Int("id");
            var envs = InstanceEnvs(rel);
            var warnings = new List<string>();
            int? firstEnv = null;
            foreach (var defEnvId in deploy)
            {
                var env = envs.FirstOrDefault(e => e.DefinitionEnvironmentId == defEnvId);
                if (env is null) continue;
                firstEnv ??= env.Id;
                if (env.Status is not ("notStarted" or "undefined")) continue; // ya arrancó por su trigger
                try
                {
                    await client.SetReleaseEnvironmentStatusAsync(o.Ref.Name, projectId, releaseId, env.Id, "inProgress",
                        "Desplegado desde AzureDevOps Lens", o.Pat, ct);
                }
                catch (DevOpsException ex) { warnings.Add($"La release se creó, pero no se pudo desplegar {env.Name}: {ex.Message}"); }
            }
            firstEnv ??= envs.FirstOrDefault(e => e.Status is not ("notStarted" or "undefined"))?.Id ?? envs.FirstOrDefault()?.Id;

            InvalidateReleaseCaches(o, projectId, releaseId);
            log.LogInformation("Release {Def} creada en {Org}/{Project}: release {Id}, entornos desplegados {Envs}",
                definitionId, o.Ref.Name, projectId, releaseId, string.Join(",", deploy));
            return new ReleaseCreateResultDto(releaseId, rel.Str("name"), rel.Str("_links", "web", "href"), firstEnv, warnings);
        }
        catch (DevOpsException ex) { throw FriendlyRelease(ex, "crear la release"); }
    }

    /// <summary>Despliega (status inProgress) o cancela (status canceled) un entorno de una release existente.</summary>
    public async Task<bool> SetReleaseEnvironmentAsync(Guid userId, Guid orgId, string projectId, int releaseId, int environmentId,
        bool deploy, string? comment, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return false;
        comment = string.IsNullOrWhiteSpace(comment) ? "Desde AzureDevOps Lens" : comment.Trim();
        if (comment.Length > 500) throw new ArgumentException("Comentario demasiado largo.");
        try
        {
            await client.SetReleaseEnvironmentStatusAsync(o.Ref.Name, projectId, releaseId, environmentId,
                deploy ? "inProgress" : "canceled", comment, o.Pat, ct);
        }
        catch (DevOpsException ex) { throw FriendlyRelease(ex, deploy ? "desplegar el entorno" : "cancelar el despliegue"); }
        InvalidateReleaseCaches(o, projectId, releaseId);
        cache.Remove($"reldetail:{K(o.Ref.Id)}:{releaseId}:{environmentId}");
        log.LogInformation("Release {Id} entorno {Env} {Action} en {Org}/{Project}", releaseId, environmentId,
            deploy ? "desplegado" : "cancelado", o.Ref.Name, projectId);
        return true;
    }

    private void InvalidateReleaseCaches(OrgCtx o, string projectId, int releaseId)
    {
        cache.Remove($"pipelines:{K(o.Ref.Id)}:{projectId}");
        cache.Remove($"relraw:{K(o.Ref.Id)}:{releaseId}");
    }
}
