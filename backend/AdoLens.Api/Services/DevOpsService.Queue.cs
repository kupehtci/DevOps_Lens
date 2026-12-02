using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using AdoLens.Api.Models;

namespace AdoLens.Api.Services;

/// <summary>Lanzar y cancelar ejecuciones de pipelines (YAML y clásicas).</summary>
public partial class DevOpsService
{
    [GeneratedRegex(@"^[A-Za-z0-9_.\-]{1,128}$")]
    private static partial Regex NameRegex();

    [GeneratedRegex(@"^[^\s~^:?*\[\\]{1,250}$")]
    private static partial Regex BranchRegex();

    private static readonly HashSet<string> ScalarTypes = new(StringComparer.OrdinalIgnoreCase) { "string", "number", "boolean" };

    private static DevOpsException Friendly(DevOpsException ex, string action) => ex.Status == HttpStatusCode.Forbidden
        ? new DevOpsException($"Sin permiso para {action}: el PAT necesita Build (Read & execute) y su dueño permiso para encolar/detener builds en esta pipeline.", ex.Status)
        : ex;

    public async Task<QueueInfoDto?> GetQueueInfoAsync(Guid userId, Guid orgId, string projectId, int definitionId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var d = await client.BuildDefinitionAsync(o.Ref.Name, projectId, definitionId, o.Pat, ct);
        var warnings = new List<string>();
        var isYaml = d.Int("process", "type") == 2;
        var repoId = d.Str("repository", "id");
        var repoType = d.Str("repository", "type");
        var defaultBranch = d.Str("repository", "defaultBranch")?.Replace("refs/heads/", "");

        var branches = new List<string>();
        if (string.Equals(repoType, "TfsGit", StringComparison.OrdinalIgnoreCase) && repoId is not null)
        {
            try { branches = (await client.BranchesAsync(o.Ref.Name, projectId, repoId, o.Pat, ct)).Order(StringComparer.OrdinalIgnoreCase).ToList(); }
            catch (DevOpsException ex) { warnings.Add("No se pudieron leer las ramas: " + ex.Message); }
        }

        var variables = new List<QueueVariableDto>();
        if (d.Prop("variables") is { ValueKind: JsonValueKind.Object } vars)
            foreach (var v in vars.EnumerateObject())
                if (v.Value.Bool("allowOverride"))
                    variables.Add(new QueueVariableDto(v.Name, v.Value.Bool("isSecret") ? null : v.Value.Str("value"), v.Value.Bool("isSecret")));

        var parameters = new List<QueueParameterDto>();
        var complex = new List<string>();
        var yamlPath = d.Str("process", "yamlFilename");
        if (isYaml && yamlPath is not null && repoId is not null && string.Equals(repoType, "TfsGit", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                var text = await client.RepoFileAsync(o.Ref.Name, repoId, yamlPath, o.Pat, ct, defaultBranch);
                foreach (var p in ParseYamlParameters(text))
                    if (ScalarTypes.Contains(p.Type)) parameters.Add(p);
                    else complex.Add(p.Name);
            }
            catch (DevOpsException ex) { warnings.Add($"No se pudo leer {yamlPath} para obtener sus parámetros: {ex.Message}"); }
        }

        return new QueueInfoDto(definitionId, d.Str("name") ?? "", isYaml ? "yaml" : "classic", d.Str("repository", "name"), repoType,
            defaultBranch, branches, variables.OrderBy(v => v.Name).ToList(), parameters, complex, d.Str("queueStatus"), warnings);
    }

    public async Task<QueueResultDto?> QueueRunAsync(Guid userId, Guid orgId, string projectId, int definitionId, QueueRunRequest req,
        CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var branch = string.IsNullOrWhiteSpace(req.Branch) ? null : req.Branch.Trim().Replace("refs/heads/", "");
        if (branch is not null && !BranchRegex().IsMatch(branch)) throw new ArgumentException("Rama no válida.");
        var variables = Clean(req.Variables, "variable");
        var parameters = Clean(req.Parameters, "parámetro");

        var d = await client.BuildDefinitionAsync(o.Ref.Name, projectId, definitionId, o.Pat, ct);
        var isYaml = d.Int("process", "type") == 2;
        if (!isYaml && parameters.Count > 0) throw new ArgumentException("Las pipelines clásicas no tienen parámetros de plantilla.");

        try
        {
            var run = isYaml
                ? await client.RunPipelineAsync(o.Ref.Name, projectId, definitionId, branch, parameters, variables, o.Pat, ct)
                : await client.QueueBuildAsync(o.Ref.Name, projectId, definitionId, branch, variables, o.Pat, ct);
            var id = run.Int("id");
            cache.Remove($"pipelines:{K(o.Ref.Id)}:{projectId}");
            log.LogInformation("Pipeline {Def} lanzada en {Org}/{Project} (rama {Branch}): ejecución {Id}", definitionId, o.Ref.Name, projectId, branch ?? "por defecto", id);
            return new QueueResultDto(id, run.Str("name") ?? run.Str("buildNumber"), run.Str("_links", "web", "href"));
        }
        catch (DevOpsException ex) { throw Friendly(ex, "lanzar la pipeline"); }
    }

    public async Task<bool> CancelRunAsync(Guid userId, Guid orgId, string projectId, int buildId, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return false;
        try { await client.CancelBuildAsync(o.Ref.Name, projectId, buildId, o.Pat, ct); }
        catch (DevOpsException ex) { throw Friendly(ex, "cancelar la ejecución"); }
        cache.Remove($"pipelines:{K(o.Ref.Id)}:{projectId}");
        cache.Remove($"rundetail:{K(o.Ref.Id)}:{buildId}");
        log.LogInformation("Ejecución {Id} cancelada en {Org}/{Project}", buildId, o.Ref.Name, projectId);
        return true;
    }

    private static Dictionary<string, string> Clean(Dictionary<string, string>? src, string what)
    {
        var res = new Dictionary<string, string>();
        foreach (var (k, v) in src ?? [])
        {
            if (!NameRegex().IsMatch(k)) throw new ArgumentException($"Nombre de {what} no válido: {k}");
            if (v.Length > 4000) throw new ArgumentException($"Valor demasiado largo en {k}.");
            res[k] = v;
        }
        return res.Count > 100 ? throw new ArgumentException("Demasiados valores.") : res;
    }

    // ---------------------------------------------------------------- parámetros YAML

    /// <summary>
    /// Lee el bloque <c>parameters:</c> de nivel superior de un YAML de pipeline sin depender de una librería YAML.
    /// Admite la forma de lista (<c>- name: x / type / default / values</c>) y la forma antigua de mapa (<c>x: valor</c>).
    /// Ante cualquier forma que no entienda devuelve lo que haya podido leer: el usuario siempre puede añadir parámetros a mano.
    /// </summary>
    public static List<QueueParameterDto> ParseYamlParameters(string yaml)
    {
        var lines = yaml.Replace("\r", "").Split('\n');
        var start = Array.FindIndex(lines, l => Regex.IsMatch(l, @"^parameters\s*:\s*(#.*)?$"));
        if (start < 0) return [];

        var block = new List<string>();
        for (var i = start + 1; i < lines.Length; i++)
        {
            var l = lines[i];
            if (l.Trim().Length == 0 || l.TrimStart().StartsWith('#')) continue;
            if (!char.IsWhiteSpace(l[0]) && !l.StartsWith('-')) break; // siguiente clave de nivel superior
            block.Add(l);
        }
        if (block.Count == 0) return [];

        static int Indent(string l) => l.Length - l.TrimStart().Length;
        static string Scalar(string v)
        {
            v = v.Trim();
            if (v.Length > 0 && v[0] is '"' or '\'')
            {
                var q = v[0];
                var end = v.IndexOf(q, 1);
                return end > 0 ? v[1..end] : v[1..];
            }
            var hash = v.IndexOf(" #", StringComparison.Ordinal);
            return (hash >= 0 ? v[..hash] : v).Trim();
        }

        var result = new List<QueueParameterDto>();
        if (!block[0].TrimStart().StartsWith('-'))
        {
            // Forma de mapa: "  nombre: valor"
            var ind = Indent(block[0]);
            foreach (var l in block.Where(l => Indent(l) == ind))
            {
                var m = Regex.Match(l.Trim(), @"^([A-Za-z0-9_.\-]+)\s*:\s*(.*)$");
                if (m.Success) result.Add(new QueueParameterDto(m.Groups[1].Value, null,
                    m.Groups[2].Value.Trim().Length == 0 ? "object" : "string", Scalar(m.Groups[2].Value), []));
            }
            return result;
        }

        // Forma de lista: cada elemento empieza por "- " al mismo nivel.
        var itemIndent = Indent(block[0]);
        var items = new List<List<string>>();
        foreach (var l in block)
        {
            if (Indent(l) == itemIndent && l.TrimStart().StartsWith('-')) items.Add([]);
            if (items.Count > 0) items[^1].Add(l);
        }

        foreach (var item in items)
        {
            // Normaliza la primera línea ("- name: x") como si fuera una clave más del elemento.
            var first = item[0];
            var keyIndent = Indent(first) + 2;
            var rows = new List<(int Indent, string Text)> { (keyIndent, first.TrimStart()[1..].Trim()) };
            rows.AddRange(item.Skip(1).Select(l => (Indent(l), l.Trim())));

            string? name = null, display = null, type = "string", def = null;
            var values = new List<string>();
            var keyLevel = rows.Skip(1).Select(r => r.Indent).DefaultIfEmpty(keyIndent).Min();
            keyLevel = Math.Min(keyLevel, keyIndent);
            for (var i = 0; i < rows.Count; i++)
            {
                var (ind, text) = rows[i];
                if (i > 0 && ind > keyLevel) continue; // contenido anidado de otra clave
                var m = Regex.Match(text, @"^([A-Za-z]+)\s*:\s*(.*)$");
                if (!m.Success) continue;
                var (k, v) = (m.Groups[1].Value, m.Groups[2].Value);
                switch (k)
                {
                    case "name": name = Scalar(v); break;
                    case "displayName": display = Scalar(v); break;
                    case "type": type = Scalar(v); break;
                    case "default":
                        def = v.Trim().Length == 0 ? null : Scalar(v);
                        break;
                    case "values":
                        if (v.Trim().StartsWith('['))
                            values.AddRange(v.Trim().Trim('[', ']').Split(',').Select(Scalar).Where(x => x.Length > 0));
                        else
                            for (var j = i + 1; j < rows.Count && rows[j].Text.StartsWith('-') && rows[j].Indent >= keyLevel; j++)
                                values.Add(Scalar(rows[j].Text[1..]));
                        break;
                }
            }
            if (name is not null) result.Add(new QueueParameterDto(name, display, type, def, values));
        }
        return result;
    }
}
