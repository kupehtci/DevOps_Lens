using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AdoLens.Api.Services;

public class DevOpsException(string message, HttpStatusCode? status = null) : Exception(message)
{
    public HttpStatusCode? Status { get; } = status;
}

/// <summary>
/// Cliente REST de bajo nivel para Azure DevOps Services (dev.azure.com).
/// Autenticación Basic con PAT. Devuelve JsonElement y deja el mapeo al servicio.
/// </summary>
public partial class AzureDevOpsClient(HttpClient http)
{
    public const string ApiVersion = "7.1";

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9\-_.]{0,62}$")]
    private static partial Regex OrgNameRegex();

    public static bool IsValidOrgName(string name) => OrgNameRegex().IsMatch(name);

    private static string Esc(string s) => Uri.EscapeDataString(s);

    public static string Core(string org) => $"https://dev.azure.com/{Esc(org)}";
    public static string Vssps(string org) => $"https://vssps.dev.azure.com/{Esc(org)}";
    public static string Vsrm(string org) => $"https://vsrm.dev.azure.com/{Esc(org)}";
    public static string Vsaex(string org) => $"https://vsaex.dev.azure.com/{Esc(org)}";

    public Task<(JsonElement Body, HttpResponseHeaders Headers)> GetWithHeadersAsync(
        string url, string pat, CancellationToken ct) => SendAsync(HttpMethod.Get, url, pat, null, ct);

    public async Task<(JsonElement Body, HttpResponseHeaders Headers)> SendAsync(
        HttpMethod method, string url, string pat, object? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, url);
        if (body is not null) req.Content = JsonContent.Create(body, options: JsonOpts);
        else if (method == HttpMethod.Put || method == HttpMethod.Post) req.Content = new ByteArrayContent([]);
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.ASCII.GetBytes(":" + pat)));
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var res = await http.SendAsync(req, ct);
        if (res.StatusCode == HttpStatusCode.NoContent) return (EmptyObject, res.Headers);
        var isJson = res.Content.Headers.ContentType?.MediaType?.Contains("json") == true;

        // Un PAT inválido suele devolver 203 + HTML de login en lugar de 401.
        if (res.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.NonAuthoritativeInformation || (res.IsSuccessStatusCode && !isJson))
            throw new DevOpsException("PAT inválido o caducado.", HttpStatusCode.Unauthorized);
        if (res.StatusCode == HttpStatusCode.Forbidden)
            throw new DevOpsException("El PAT no tiene permisos suficientes para esta operación.", res.StatusCode);
        if (res.StatusCode == HttpStatusCode.NotFound)
            throw new DevOpsException("Recurso u organización no encontrada.", res.StatusCode);
        if (!res.IsSuccessStatusCode)
        {
            var text = await res.Content.ReadAsStringAsync(ct);
            var msg = TryExtractMessage(text) ?? res.ReasonPhrase ?? "Error";
            throw new DevOpsException($"Azure DevOps respondió {(int)res.StatusCode}: {msg}", res.StatusCode);
        }

        await using var stream = await res.Content.ReadAsStreamAsync(ct);
        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
        return (doc.RootElement.Clone(), res.Headers);
    }

    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    private static readonly JsonElement EmptyObject = JsonDocument.Parse("{}").RootElement.Clone();

    /// <summary>Descarga texto plano (logs). Limita el tamaño para no cargar logs gigantes en memoria.</summary>
    public async Task<string> GetTextAsync(string url, string pat, CancellationToken ct, int maxChars = 4_000_000)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.ASCII.GetBytes(":" + pat)));
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/plain"));
        using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        var media = res.Content.Headers.ContentType?.MediaType ?? "";
        if (res.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.NonAuthoritativeInformation || media.Contains("html"))
            throw new DevOpsException("PAT inválido o caducado.", HttpStatusCode.Unauthorized);
        if (res.StatusCode == HttpStatusCode.Forbidden)
            throw new DevOpsException("El PAT no tiene permisos para leer los logs (Build: Read).", res.StatusCode);
        if (res.StatusCode == HttpStatusCode.NotFound)
            throw new DevOpsException("Log no disponible todavía.", res.StatusCode);
        if (!res.IsSuccessStatusCode)
            throw new DevOpsException($"Azure DevOps respondió {(int)res.StatusCode} al leer el log.", res.StatusCode);

        await using var stream = await res.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream);
        var buf = new char[maxChars];
        var read = 0;
        int n;
        while (read < maxChars && (n = await reader.ReadAsync(buf.AsMemory(read, maxChars - read), ct)) > 0) read += n;
        return new string(buf, 0, read);
    }

    public async Task<JsonElement> GetAsync(string url, string pat, CancellationToken ct)
        => (await GetWithHeadersAsync(url, pat, ct)).Body;

    private static string? TryExtractMessage(string text)
    {
        try
        {
            using var d = JsonDocument.Parse(text);
            return d.RootElement.TryGetProperty("message", out var m) ? m.GetString() : null;
        }
        catch { return null; }
    }

    // ---------------- Endpoints ----------------

    public Task<JsonElement> ConnectionDataAsync(string org, string pat, CancellationToken ct)
        => GetAsync($"{Core(org)}/_apis/connectionData", pat, ct);

    public async Task<List<JsonElement>> ProjectsAsync(string org, string pat, CancellationToken ct)
    {
        var all = new List<JsonElement>();
        string? token = null;
        do
        {
            var url = $"{Core(org)}/_apis/projects?$top=500&api-version={ApiVersion}"
                      + (token is null ? "" : $"&continuationToken={Esc(token)}");
            var (body, headers) = await GetWithHeadersAsync(url, pat, ct);
            all.AddRange(Values(body));
            token = headers.TryGetValues("x-ms-continuationtoken", out var v) ? v.FirstOrDefault() : null;
        } while (!string.IsNullOrEmpty(token) && all.Count < 5000);
        return all;
    }

    public async Task<List<JsonElement>> PoolsAsync(string org, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/_apis/distributedtask/pools?api-version={ApiVersion}", pat, ct));

    public async Task<List<JsonElement>> AgentsAsync(string org, int poolId, string pat, CancellationToken ct)
        => Values(await GetAsync(
            $"{Core(org)}/_apis/distributedtask/pools/{poolId}/agents?includeAssignedRequest=true&includeLastCompletedRequest=true&api-version={ApiVersion}",
            pat, ct));

    /// <summary>Peticiones de trabajo pendientes o en curso en un pool.</summary>
    public async Task<List<JsonElement>> ActiveJobRequestsAsync(string org, int poolId, string pat, CancellationToken ct)
        => Values(await GetAsync(
            $"{Core(org)}/_apis/distributedtask/pools/{poolId}/jobrequests?completedRequestCount=0&api-version={ApiVersion}",
            pat, ct));

    public async Task<List<JsonElement>> BuildsAsync(string org, string project, string pat, CancellationToken ct,
        int top = 50, DateTime? minTime = null, string? statusFilter = null)
    {
        // Azure DevOps sólo admite statusFilter=completed con orden por fecha de fin; además así
        // minTime filtra por finishTime, que es lo que interesa para analíticas.
        var order = statusFilter == "completed" ? "finishTimeDescending" : "queueTimeDescending";
        var url = $"{Core(org)}/{Esc(project)}/_apis/build/builds?$top={top}&queryOrder={order}&api-version={ApiVersion}";
        if (minTime is not null) url += $"&minTime={Esc(minTime.Value.ToString("o"))}";
        if (statusFilter is not null) url += $"&statusFilter={Esc(statusFilter)}";
        return Values(await GetAsync(url, pat, ct));
    }

    public async Task<List<JsonElement>> RepositoriesAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/git/repositories?api-version={ApiVersion}", pat, ct));

    /// <summary>Todos los repositorios de la organización (incluye el proyecto de cada uno).</summary>
    public async Task<List<JsonElement>> OrgRepositoriesAsync(string org, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/_apis/git/repositories?api-version={ApiVersion}", pat, ct));

    /// <summary>Árbol completo (sólo rutas) de la rama por defecto de un repositorio.</summary>
    public async Task<List<JsonElement>> RepoTreeAsync(string org, string repoId, string pat, CancellationToken ct)
        => Values(await GetAsync(
            $"{Core(org)}/_apis/git/repositories/{Esc(repoId)}/items?recursionLevel=Full&scopePath=%2F&api-version={ApiVersion}",
            pat, ct));

    /// <summary>Contenido de un fichero de la rama por defecto.</summary>
    public async Task<string> RepoFileAsync(string org, string repoId, string path, string pat, CancellationToken ct, string? branch = null)
        => await GetTextAsync(
            $"{Core(org)}/_apis/git/repositories/{Esc(repoId)}/items?path={Esc(path)}&api-version={ApiVersion}"
            + (branch is null ? "" : $"&versionDescriptor.version={Esc(branch)}&versionDescriptor.versionType=branch"),
            pat, ct, maxChars: 200_000);

    // ---------------- Lanzar / cancelar ejecuciones ----------------

    public Task<JsonElement> BuildDefinitionAsync(string org, string project, int definitionId, string pat, CancellationToken ct)
        => GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/definitions/{definitionId}?api-version={ApiVersion}", pat, ct);

    /// <summary>Ramas de un repositorio Git (nombre sin refs/heads/).</summary>
    public async Task<List<string>> BranchesAsync(string org, string project, string repoId, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/git/repositories/{Esc(repoId)}/refs?filter=heads/&$top=1000&api-version={ApiVersion}", pat, ct))
            .Select(r => r.Str("name")?.Replace("refs/heads/", "")).Where(n => !string.IsNullOrEmpty(n)).Select(n => n!).ToList();

    /// <summary>Lanza una pipeline YAML (API de Pipelines: admite parámetros de plantilla).</summary>
    public async Task<JsonElement> RunPipelineAsync(string org, string project, int pipelineId, string? branch,
        Dictionary<string, string> templateParameters, Dictionary<string, string> variables, string pat, CancellationToken ct)
        => (await SendAsync(HttpMethod.Post, $"{Core(org)}/{Esc(project)}/_apis/pipelines/{pipelineId}/runs?api-version={ApiVersion}", pat, new
        {
            resources = branch is null ? null : new { repositories = new { self = new { refName = "refs/heads/" + branch } } },
            templateParameters,
            variables = variables.ToDictionary(v => v.Key, v => new { value = v.Value }),
        }, ct)).Body;

    /// <summary>Encola una build clásica.</summary>
    public async Task<JsonElement> QueueBuildAsync(string org, string project, int definitionId, string? branch,
        Dictionary<string, string> variables, string pat, CancellationToken ct)
        => (await SendAsync(HttpMethod.Post, $"{Core(org)}/{Esc(project)}/_apis/build/builds?api-version={ApiVersion}", pat, new
        {
            definition = new { id = definitionId },
            sourceBranch = branch is null ? null : "refs/heads/" + branch,
            parameters = variables.Count == 0 ? null : JsonSerializer.Serialize(variables),
        }, ct)).Body;

    /// <summary>Solicita la cancelación de una ejecución en cola o en curso.</summary>
    public Task CancelBuildAsync(string org, string project, int buildId, string pat, CancellationToken ct)
        => SendAsync(HttpMethod.Patch, $"{Core(org)}/{Esc(project)}/_apis/build/builds/{buildId}?api-version={ApiVersion}", pat,
            new { status = "cancelling" }, ct);

    public Task<JsonElement> ReleaseDefinitionAsync(string org, string project, int definitionId, string pat, CancellationToken ct)
        => GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/definitions/{definitionId}?api-version={ApiVersion}", pat, ct);

    /// <summary>Versiones disponibles (y la de por defecto) de cada artefacto de una definición de release.</summary>
    public Task<JsonElement> ReleaseArtifactVersionsAsync(string org, string project, int definitionId, string pat, CancellationToken ct)
        => GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/artifacts/versions?releaseDefinitionId={definitionId}&api-version=7.1-preview.1", pat, ct);

    /// <summary>Últimas releases de una definición con el estado de sus entornos.</summary>
    public async Task<List<JsonElement>> ReleasesOfDefinitionAsync(string org, string project, int definitionId, string pat, CancellationToken ct, int top = 10)
        => Values(await GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/releases?definitionId={definitionId}&$top={top}&$expand=environments&queryOrder=descending&api-version={ApiVersion}", pat, ct));

    /// <summary>Crea una release. Sin artefactos, Azure DevOps usa la versión por defecto de cada uno.</summary>
    public async Task<JsonElement> CreateReleaseAsync(string org, string project, int definitionId, string? description,
        List<(string Alias, string Id, string Name)>? artifacts, Dictionary<string, string> variables, string pat, CancellationToken ct)
        => (await SendAsync(HttpMethod.Post, $"{Vsrm(org)}/{Esc(project)}/_apis/release/releases?api-version={ApiVersion}", pat, new
        {
            definitionId,
            description,
            isDraft = false,
            reason = "manual",
            artifacts = artifacts?.Select(a => new { alias = a.Alias, instanceReference = new { id = a.Id, name = a.Name } }).ToList(),
            variables = variables.Count == 0 ? null : variables.ToDictionary(v => v.Key, v => new { value = v.Value }),
        }, ct)).Body;

    /// <summary>Cambia el estado de un entorno de una release: inProgress = desplegar, canceled = cancelar el despliegue.</summary>
    public Task SetReleaseEnvironmentStatusAsync(string org, string project, int releaseId, int environmentId, string status,
        string? comment, string pat, CancellationToken ct)
        => SendAsync(HttpMethod.Patch, $"{Vsrm(org)}/{Esc(project)}/_apis/release/releases/{releaseId}/environments/{environmentId}?api-version=7.1-preview.7", pat,
            new { status, comment = comment ?? "" }, ct);

    /// <summary>Despliegues de Releases clásicas (uno por entorno e intento), del más reciente al más antiguo.</summary>
    public async Task<List<JsonElement>> DeploymentsAsync(string org, string project, string pat, CancellationToken ct,
        int top = 50, DateTime? minStartedTime = null)
    {
        var all = new List<JsonElement>();
        string? token = null;
        do
        {
            var url = $"{Vsrm(org)}/{Esc(project)}/_apis/release/deployments?queryOrder=descending&$top={Math.Min(100, top - all.Count)}&api-version={ApiVersion}";
            if (minStartedTime is not null) url += $"&minStartedTime={Esc(minStartedTime.Value.ToString("o"))}";
            if (token is not null) url += $"&continuationToken={Esc(token)}";
            var (body, headers) = await GetWithHeadersAsync(url, pat, ct);
            var page = Values(body);
            all.AddRange(page);
            token = page.Count > 0 && headers.TryGetValues("x-ms-continuationtoken", out var v) ? v.FirstOrDefault() : null;
        } while (!string.IsNullOrEmpty(token) && all.Count < top);
        return all;
    }

    /// <summary>Ids de las definiciones de build YAML (processType=2) de un proyecto.</summary>
    public async Task<HashSet<int>> YamlDefinitionIdsAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/definitions?processType=2&$top=5000&api-version={ApiVersion}", pat, ct))
            .Select(d => d.Int("id")).ToHashSet();

    /// <summary>Service connections de un proyecto (incluidas las que fallan al inicializarse).</summary>
    public async Task<List<JsonElement>> ServiceEndpointsAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/serviceendpoint/endpoints?includeFailed=true&api-version={ApiVersion}", pat, ct));

    /// <summary>Definiciones de build con su última ejecución (y la última completada).</summary>
    public async Task<List<JsonElement>> BuildDefinitionsAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/definitions?includeLatestBuilds=true&$top=1000&api-version={ApiVersion}", pat, ct));

    /// <summary>Definiciones YAML con todas sus propiedades (fichero YAML y repositorio).</summary>
    public async Task<List<JsonElement>> YamlDefinitionsAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/definitions?processType=2&includeAllProperties=true&$top=1000&api-version={ApiVersion}", pat, ct));

    public async Task<List<JsonElement>> ReleaseDefinitionsAsync(string org, string project, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/definitions?$expand=environments,artifacts&$top=1000&api-version={ApiVersion}", pat, ct));

    /// <summary>Últimas releases del proyecto con el estado de cada entorno.</summary>
    public async Task<List<JsonElement>> RecentReleasesAsync(string org, string project, string pat, CancellationToken ct, int top = 100)
        => Values(await GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/releases?$top={top}&$expand=environments&queryOrder=descending&api-version={ApiVersion}", pat, ct));

    public Task<JsonElement> ReleaseAsync(string org, string project, int releaseId, string pat, CancellationToken ct)
        => GetAsync($"{Vsrm(org)}/{Esc(project)}/_apis/release/releases/{releaseId}?api-version={ApiVersion}", pat, ct);

    /// <summary>Log de una tarea de release. Sólo se aceptan URLs del propio vsrm de la organización.</summary>
    public Task<string> ReleaseLogAsync(string org, string logUrl, string pat, CancellationToken ct)
    {
        if (!logUrl.StartsWith(Vsrm(org) + "/", StringComparison.OrdinalIgnoreCase))
            throw new DevOpsException("URL de log no válida.");
        return GetTextAsync(logUrl, pat, ct);
    }

    public Task<JsonElement> BuildAsync(string org, string project, int buildId, string pat, CancellationToken ct)
        => GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/builds/{buildId}?api-version={ApiVersion}", pat, ct);

    /// <summary>Registros del timeline (stages, jobs, tasks). Vacío si la ejecución aún no ha empezado.</summary>
    public async Task<List<JsonElement>> TimelineAsync(string org, string project, int buildId, string pat, CancellationToken ct)
    {
        var body = await GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/builds/{buildId}/timeline?api-version={ApiVersion}", pat, ct);
        return body.TryGetProperty("records", out var r) && r.ValueKind == JsonValueKind.Array
            ? r.EnumerateArray().ToList() : new List<JsonElement>();
    }

    /// <summary>Índice de logs de la ejecución (id + número de líneas).</summary>
    public async Task<List<JsonElement>> BuildLogsAsync(string org, string project, int buildId, string pat, CancellationToken ct)
        => Values(await GetAsync($"{Core(org)}/{Esc(project)}/_apis/build/builds/{buildId}/logs?api-version={ApiVersion}", pat, ct));

    public Task<string> BuildLogTextAsync(string org, string project, int buildId, int logId, int? startLine, int? endLine,
        string pat, CancellationToken ct)
    {
        var url = $"{Core(org)}/{Esc(project)}/_apis/build/builds/{buildId}/logs/{logId}?api-version={ApiVersion}";
        if (startLine is not null) url += $"&startLine={startLine}";
        if (endLine is not null) url += $"&endLine={endLine}";
        return GetTextAsync(url, pat, ct);
    }

    public async Task<List<JsonElement>> UserEntitlementsAsync(string org, string pat, CancellationToken ct)
    {
        var all = new List<JsonElement>();
        string? token = null;
        var guard = 0;
        do
        {
            var url = $"{Vsaex(org)}/_apis/userentitlements?api-version=7.1-preview.3"
                      + (token is null ? "" : $"&continuationToken={Esc(token)}");
            var body = await GetAsync(url, pat, ct);
            if (body.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
                all.AddRange(items.EnumerateArray());
            else if (body.TryGetProperty("members", out var members) && members.ValueKind == JsonValueKind.Array)
                all.AddRange(members.EnumerateArray());
            token = body.TryGetProperty("continuationToken", out var t) && t.ValueKind == JsonValueKind.String
                ? t.GetString() : null;
        } while (!string.IsNullOrEmpty(token) && ++guard < 50);
        return all;
    }

    public Task<JsonElement> UserEntitlementAsync(string org, string userId, string pat, CancellationToken ct)
        => GetAsync($"{Vsaex(org)}/_apis/userentitlements/{Esc(userId)}?api-version=7.1-preview.3", pat, ct);

    public async Task<List<string>> MembershipsUpAsync(string org, string descriptor, string pat, CancellationToken ct)
    {
        var body = await GetAsync(
            $"{Vssps(org)}/_apis/graph/Memberships/{Esc(descriptor)}?direction=up&api-version=7.1-preview.1", pat, ct);
        return Values(body)
            .Select(v => v.TryGetProperty("containerDescriptor", out var c) ? c.GetString() : null)
            .Where(s => !string.IsNullOrEmpty(s)).Select(s => s!).ToList();
    }

    public Task<JsonElement> GroupAsync(string org, string descriptor, string pat, CancellationToken ct)
        => GetAsync($"{Vssps(org)}/_apis/graph/groups/{Esc(descriptor)}?api-version=7.1-preview.1", pat, ct);

    /// <summary>Descriptor de ámbito (scope) de un proyecto, necesario para listar sus grupos.</summary>
    public async Task<string?> ScopeDescriptorAsync(string org, string projectId, string pat, CancellationToken ct)
        => (await GetAsync($"{Vssps(org)}/_apis/graph/descriptors/{Esc(projectId)}?api-version=7.1-preview.1", pat, ct)).Str("value");

    public async Task<List<JsonElement>> GroupsInScopeAsync(string org, string scopeDescriptor, string pat, CancellationToken ct)
        => Values(await GetAsync(
            $"{Vssps(org)}/_apis/graph/groups?scopeDescriptor={Esc(scopeDescriptor)}&api-version=7.1-preview.1", pat, ct));

    public async Task<List<string>> MembershipsDownAsync(string org, string descriptor, string pat, CancellationToken ct)
    {
        var body = await GetAsync(
            $"{Vssps(org)}/_apis/graph/Memberships/{Esc(descriptor)}?direction=down&api-version=7.1-preview.1", pat, ct);
        return Values(body)
            .Select(v => v.Str("memberDescriptor"))
            .Where(s => !string.IsNullOrEmpty(s)).Select(s => s!).ToList();
    }

    /// <summary>Resuelve varios descriptores (usuarios o grupos) en una sola llamada.</summary>
    public async Task<List<(string Descriptor, JsonElement Subject)>> SubjectLookupAsync(
        string org, IEnumerable<string> descriptors, string pat, CancellationToken ct)
    {
        var result = new List<(string, JsonElement)>();
        foreach (var chunk in descriptors.Chunk(100))
        {
            var (body, _) = await SendAsync(HttpMethod.Post,
                $"{Vssps(org)}/_apis/graph/subjectlookup?api-version=7.1-preview.1", pat,
                new { lookupKeys = chunk.Select(d => new { descriptor = d }) }, ct);
            if (body.Prop("value") is { ValueKind: JsonValueKind.Object } dict)
                foreach (var p in dict.EnumerateObject()) result.Add((p.Name, p.Value));
        }
        return result;
    }

    // ---------------- Escritura de accesos (Graph / User Entitlements) ----------------

    /// <summary>Búsqueda de usuarios y grupos (incluye Entra ID) por nombre o email.</summary>
    public async Task<List<JsonElement>> SubjectQueryAsync(string org, string query, string pat, CancellationToken ct)
        => Values((await SendAsync(HttpMethod.Post, $"{Vssps(org)}/_apis/graph/subjectquery?api-version=7.1-preview.1", pat,
            new { query, subjectKind = new[] { "User", "Group" } }, ct)).Body);

    /// <summary>Añade un usuario o grupo a un grupo (idempotente).</summary>
    public Task AddMembershipAsync(string org, string subject, string container, string pat, CancellationToken ct)
        => SendAsync(HttpMethod.Put,
            $"{Vssps(org)}/_apis/graph/memberships/{Esc(subject)}/{Esc(container)}?api-version=7.1-preview.1", pat, null, ct);

    public Task RemoveMembershipAsync(string org, string subject, string container, string pat, CancellationToken ct)
        => SendAsync(HttpMethod.Delete,
            $"{Vssps(org)}/_apis/graph/memberships/{Esc(subject)}/{Esc(container)}?api-version=7.1-preview.1", pat, null, ct);

    /// <summary>Invita (da de alta) un usuario en la organización con el nivel de acceso indicado.</summary>
    public async Task<JsonElement> AddUserEntitlementAsync(string org, string principalName, string licenseType, string pat, CancellationToken ct)
        => (await SendAsync(HttpMethod.Post, $"{Vsaex(org)}/_apis/userentitlements?api-version=7.1-preview.3", pat, new
        {
            accessLevel = new { accountLicenseType = licenseType },
            user = new { principalName, subjectKind = "user" },
            projectEntitlements = Array.Empty<object>(),
        }, ct)).Body;

    private static List<JsonElement> Values(JsonElement body)
        => body.TryGetProperty("value", out var v) && v.ValueKind == JsonValueKind.Array
            ? v.EnumerateArray().ToList()
            : new List<JsonElement>();
}

/// <summary>Helpers para leer JsonElement de forma tolerante.</summary>
public static class Json
{
    public static JsonElement? Prop(this JsonElement e, params string[] path)
    {
        var cur = e;
        foreach (var p in path)
        {
            if (cur.ValueKind != JsonValueKind.Object || !cur.TryGetProperty(p, out var next)) return null;
            cur = next;
        }
        return cur.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined ? null : cur;
    }

    public static string? Str(this JsonElement e, params string[] path)
    {
        var p = e.Prop(path);
        return p?.ValueKind switch
        {
            JsonValueKind.String => p.Value.GetString(),
            JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False => p.Value.ToString(),
            _ => null
        };
    }

    public static int Int(this JsonElement e, params string[] path)
        => e.Prop(path) is { ValueKind: JsonValueKind.Number } p && p.TryGetInt32(out var i) ? i : 0;

    public static long Long(this JsonElement e, params string[] path)
        => e.Prop(path) is { ValueKind: JsonValueKind.Number } p && p.TryGetInt64(out var i) ? i : 0;

    public static bool Bool(this JsonElement e, params string[] path)
        => e.Prop(path) is { ValueKind: JsonValueKind.True };

    public static DateTime? Date(this JsonElement e, params string[] path)
    {
        var s = e.Str(path);
        if (s is null || !DateTime.TryParse(s, null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var d)) return null;
        // Azure DevOps usa 0001-01-01 / 9999-12-31 como "sin fecha".
        return d.Year is <= 1 or >= 9999 ? null : DateTime.SpecifyKind(d, DateTimeKind.Utc);
    }
}
