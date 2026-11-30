using System.Text.Json;
using System.Text.RegularExpressions;
using AdoLens.Api.Models;

namespace AdoLens.Api.Services;

/// <summary>
/// Detecta las tecnologías de un repositorio a partir de sus rutas y de unos pocos ficheros clave
/// (package.json, *.csproj, pom.xml…). Distingue tecnología <b>principal</b> de <b>secundaria</b> para
/// no etiquetar, por ejemplo, un repo .NET como "Bash" sólo porque tenga un script suelto.
/// </summary>
public static partial class TechDetector
{
    public const string Principal = "principal";
    public const string Secondary = "secundaria";
    public const string Infra = "infra";

    // Carpetas de dependencias, compilación o entornos virtuales: no dicen nada del repo.
    private static readonly string[] NoiseDirs =
    [
        "/node_modules/", "/bin/", "/obj/", "/dist/", "/build/", "/target/", "/vendor/", "/packages/", "/.git/",
        "/venv/", "/.venv/", "/env/", "/__pycache__/", "/bower_components/", "/wwwroot/lib/", "/.angular/", "/coverage/",
        "/.idea/", "/.vs/", "/out/",
    ];

    public static bool IsNoise(string path)
    {
        var p = path.ToLowerInvariant();
        return NoiseDirs.Any(p.Contains);
    }

    private static string Name(string path) => path[(path.LastIndexOf('/') + 1)..].ToLowerInvariant();
    private static string Ext(string path) { var n = Name(path); var i = n.LastIndexOf('.'); return i < 0 ? "" : n[i..]; }
    private static int Depth(string path) => path.Count(c => c == '/');

    private static readonly string[] ProjExts = [".csproj", ".vbproj", ".fsproj"];

    /// <summary>Ficheros cuyo contenido interesa leer (sus objectId se guardan en el índice).</summary>
    public static bool IsKeyFile(string path)
    {
        if (IsNoise(path)) return false;
        var n = Name(path);
        return n is "package.json" or "pom.xml" or "build.gradle" or "build.gradle.kts" or ".nvmrc" or ".node-version"
                   or "global.json" or ".python-version" or "pyproject.toml" or "directory.build.props"
               || ProjExts.Contains(Ext(path));
    }

    // Grupos de extensiones de código fuente para medir el peso de cada lenguaje.
    private static readonly Dictionary<string, string[]> CodeExts = new()
    {
        ["dotnet"] = [".cs", ".vb", ".fs", ".cshtml", ".razor", ".aspx", ".ascx"],
        ["java"] = [".java", ".kt", ".groovy", ".jsp"],
        ["js"] = [".js", ".jsx", ".ts", ".tsx", ".vue", ".mjs"],
        ["python"] = [".py"],
        ["bash"] = [".sh", ".bash"],
        ["powershell"] = [".ps1", ".psm1"],
        ["sql"] = [".sql", ".pks", ".pkb", ".pls", ".plsql", ".pck"],
        ["forms"] = [".fmb", ".fmx", ".mmb", ".mmx", ".pll", ".plx", ".olb"],
        ["reports"] = [".rdf", ".rex", ".rep"],
    };

    private static bool IsJsNoise(string path)
    {
        var n = Name(path);
        return n.EndsWith(".min.js") || n.EndsWith(".d.ts") || n.Contains(".config.") || n.StartsWith(".")
               || n is "gulpfile.js" or "gruntfile.js" or "karma.conf.js" or "protractor.conf.js";
    }

    public static async Task<List<TechDto>> DetectAsync(string[] allFiles, Func<string, Task<string?>> read)
    {
        var files = allFiles.Where(f => !IsNoise(f)).ToArray();
        var byName = files.ToLookup(Name);
        var counts = CodeExts.ToDictionary(kv => kv.Key, kv => files.Count(f => kv.Value.Contains(Ext(f))
            && (kv.Key != "js" || !IsJsNoise(f))));
        var totalCode = Math.Max(1, counts.Values.Sum());
        var techs = new List<TechDto>();
        void Add(string name, string role, string? version, string evidence, string? category = null)
            => techs.Add(new TechDto(name, version, role, evidence, category ?? "lang"));

        // Lee hasta N ficheros (los menos profundos primero: suelen ser los "de verdad").
        async Task<List<(string Path, string Text)>> ReadMany(IEnumerable<string> paths, int max)
        {
            var list = new List<(string, string)>();
            foreach (var p in paths.OrderBy(Depth).ThenBy(p => p.Length).Take(max))
                if (await read(p) is { } t) list.Add((p, t));
            return list;
        }

        // ---------------- .NET
        var projs = files.Where(f => ProjExts.Contains(Ext(f))).ToList();
        var hasSln = files.Any(f => Ext(f) == ".sln");
        if (projs.Count > 0 || (hasSln && counts["dotnet"] > 0) || counts["dotnet"] >= 5)
        {
            var versions = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
            var props = await ReadMany(files.Where(f => Name(f) == "directory.build.props"), 2);
            foreach (var (_, text) in (await ReadMany(projs, 12)).Concat(props))
                foreach (var v in DotNetVersions(text)) versions.Add(v);
            var evidence = projs.Count > 0 ? $"{projs.Count} proyecto(s) {string.Join("/", projs.Select(Ext).Distinct())}" : $"{counts["dotnet"]} ficheros de código .NET";
            Add(".NET", Principal, versions.Count > 0 ? string.Join(", ", versions) : null, evidence);
        }

        // ---------------- Java
        var poms = byName["pom.xml"].ToList();
        var gradles = files.Where(f => Name(f) is "build.gradle" or "build.gradle.kts").ToList();
        if (poms.Count > 0 || gradles.Count > 0 || counts["java"] >= 5)
        {
            string? version = null; string? spring = null;
            foreach (var (_, text) in await ReadMany(poms.Concat(gradles), 3))
            {
                version ??= JavaVersion(text);
                spring ??= SpringBootVersion(text);
            }
            var tool = poms.Count > 0 ? "Maven" : gradles.Count > 0 ? "Gradle" : null;
            Add("Java", Principal, version is null ? null : $"Java {version}",
                tool is null ? $"{counts["java"]} ficheros .java" : $"{tool} ({poms.Count + gradles.Count} fichero(s))");
            if (spring is not null) Add("Spring Boot", Principal, spring == "" ? null : spring, "parent/plugin spring-boot", "framework");
        }

        // ---------------- Node / React / Angular
        var pkgs = byName["package.json"].ToList();
        var angularJson = files.Any(f => Name(f) is "angular.json" or ".angular-cli.json");
        if (pkgs.Count > 0 || angularJson)
        {
            var deps = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string? engines = null; var hasStart = false;
            foreach (var (_, text) in await ReadMany(pkgs, 4))
            {
                try
                {
                    using var doc = JsonDocument.Parse(text, new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
                    var root = doc.RootElement;
                    foreach (var sec in new[] { "dependencies", "devDependencies", "peerDependencies" })
                        if (root.Prop(sec) is { ValueKind: JsonValueKind.Object } o)
                            foreach (var d in o.EnumerateObject())
                                deps.TryAdd(d.Name, d.Value.ValueKind == JsonValueKind.String ? d.Value.GetString() ?? "" : "");
                    engines ??= root.Str("engines", "node");
                    hasStart |= root.Str("scripts", "start") is not null || root.Str("main") is not null;
                }
                catch (JsonException) { /* package.json inválido: se ignora */ }
            }
            string? Ver(string dep) => deps.TryGetValue(dep, out var v) ? CleanVersion(v) : null;

            var angular = angularJson || deps.ContainsKey("@angular/core");
            var angularJs = !angular && deps.ContainsKey("angular");
            var react = deps.ContainsKey("react");
            var vue = deps.ContainsKey("vue");
            var serverSide = new[] { "express", "@nestjs/core", "koa", "fastify", "hapi", "@hapi/hapi" }.Any(deps.ContainsKey);
            var framework = angular || angularJs || react || vue;

            if (angular) Add("Angular", Principal, Ver("@angular/core"), angularJson ? "angular.json" : "dependencia @angular/core", "framework");
            if (angularJs) Add("AngularJS", Principal, Ver("angular"), "dependencia angular (1.x)", "framework");
            if (react) Add(deps.ContainsKey("next") ? "React (Next.js)" : "React", Principal, Ver("react"), "dependencia react", "framework");
            if (vue) Add("Vue", Principal, Ver("vue"), "dependencia vue", "framework");

            // Node es principal si hay código JS/TS real, un framework o un servidor; si sólo hay
            // un package.json de herramientas (husky, gulp, commitlint…) dentro de otro stack, es secundario.
            var nodeVersion = engines is not null ? CleanVersion(engines) : null;
            if (nodeVersion is null)
            {
                var nvm = files.Where(f => Name(f) is ".nvmrc" or ".node-version").OrderBy(Depth).FirstOrDefault();
                if (nvm is not null && await read(nvm) is { } t) nodeVersion = CleanVersion(t.Trim());
            }
            var otherStack = techs.Any(t => t.Name is ".NET" or "Java");
            var nodeMain = framework || serverSide || counts["js"] >= 10 || (!otherStack && (counts["js"] > 0 || hasStart));
            Add("Node.js", nodeMain ? Principal : Secondary, nodeVersion,
                nodeMain ? $"{pkgs.Count} package.json · {counts["js"]} ficheros JS/TS"
                         : $"package.json de herramientas, {counts["js"]} ficheros JS/TS");
        }

        // ---------------- Oracle Forms / Reports (binarios: señal fuerte)
        if (counts["forms"] > 0) Add("Oracle Forms", Principal, null, $"{counts["forms"]} módulos .fmb/.pll/.mmb…");
        if (counts["reports"] > 0)
        {
            var rdf = files.Count(f => Ext(f) is ".rdf" or ".rex");
            // .rep es ambiguo: sólo cuenta si va acompañado de Forms o de .rdf.
            if (rdf > 0 || counts["forms"] > 0) Add("Oracle Reports", Principal, null, $"{counts["reports"]} informes .rdf/.rex/.rep");
        }

        // ---------------- Python
        var pyManifest = files.Where(f => Name(f) is "pyproject.toml" or "setup.py" or "setup.cfg" or "pipfile" or "environment.yml"
                                          || Regex.IsMatch(Name(f), @"^requirements.*\.txt$")).ToList();
        if (pyManifest.Count > 0 || counts["python"] > 0)
        {
            string? pyVer = null;
            var pv = files.Where(f => Name(f) == ".python-version").OrderBy(Depth).FirstOrDefault();
            if (pv is not null && await read(pv) is { } t) pyVer = t.Trim().Split('\n')[0];
            var pyproject = files.Where(f => Name(f) == "pyproject.toml").OrderBy(Depth).FirstOrDefault();
            if (pyVer is null && pyproject is not null && await read(pyproject) is { } pt)
                pyVer = RequiresPython().Match(pt) is { Success: true } m ? m.Groups[1].Value : null;
            var main = pyManifest.Count > 0 && counts["python"] > 0;
            techs.Add(new TechDto("Python", pyVer, main ? Principal : null,
                main ? $"{string.Join(", ", pyManifest.Select(Name).Distinct().Take(3))} · {counts["python"]} ficheros .py"
                     : $"{counts["python"]} ficheros .py sin manifiesto", "script"));
        }

        // ---------------- Scripts (su rol se decide al final según su peso)
        if (counts["bash"] > 0) techs.Add(new TechDto("Bash", null, null, $"{counts["bash"]} scripts .sh", "script"));
        if (counts["powershell"] > 0) techs.Add(new TechDto("PowerShell", null, null, $"{counts["powershell"]} scripts .ps1", "script"));
        if (counts["sql"] > 0) techs.Add(new TechDto("SQL / PL-SQL", null, null, $"{counts["sql"]} ficheros .sql/.pks/.pkb", "script"));

        // ---------------- Infraestructura
        var dockerfiles = files.Count(f => Name(f) == "dockerfile" || Name(f).StartsWith("dockerfile.") || Name(f).EndsWith(".dockerfile"));
        if (dockerfiles > 0) Add("Docker", Infra, null, $"{dockerfiles} Dockerfile", "infra");
        var tf = files.Count(f => Ext(f) == ".tf");
        if (tf > 0) Add("Terraform", Infra, null, $"{tf} ficheros .tf", "infra");
        var helm = files.Any(f => Name(f) == "chart.yaml");
        if (helm) Add("Helm", Infra, null, "Chart.yaml", "infra");

        // Rol de los scripts: principal sólo si no hay un stack "fuerte" o si pesan mucho en el código.
        var strong = techs.Any(t => t.Role == Principal);
        var scriptKey = new Dictionary<string, string> { ["Python"] = "python", ["Bash"] = "bash", ["PowerShell"] = "powershell", ["SQL / PL-SQL"] = "sql" };
        var scripts = techs.Where(t => t.Role is null).ToList();
        var top = scripts.OrderByDescending(t => counts[scriptKey[t.Name]]).FirstOrDefault();
        for (var i = 0; i < techs.Count; i++)
        {
            if (techs[i].Role is not null) continue;
            var n = counts[scriptKey[techs[i].Name]];
            var share = (double)n / totalCode;
            var main = strong
                ? share >= 0.4 && n >= 10                          // p. ej. un repo .NET con medio código en Python
                : techs[i] == top || (share >= 0.2 && n >= 3);      // repo de scripts: el mayoritario y los que pesan
            techs[i] = techs[i] with
            {
                Role = main ? Principal : Secondary,
                Evidence = $"{techs[i].Evidence} ({Math.Round(share * 100)} % del código)",
            };
        }

        return techs
            .OrderBy(t => t.Role == Principal ? 0 : t.Role == Secondary ? 1 : 2)
            .ThenBy(t => t.Category == "framework" ? 1 : 0)
            .ToList();
    }

    // ---------------------------------------------------------------- versiones

    [GeneratedRegex(@"<(TargetFrameworks?|TargetFrameworkVersion)>\s*([^<]+?)\s*</\1>", RegexOptions.IgnoreCase)]
    private static partial Regex TfmTag();

    /// <summary>net8.0 → ".NET 8", netcoreapp3.1 → ".NET Core 3.1", v4.7.2 / net48 → ".NET Framework 4.7.2 / 4.8".</summary>
    public static IEnumerable<string> DotNetVersions(string csproj)
    {
        foreach (Match m in TfmTag().Matches(csproj))
            foreach (var raw in m.Groups[2].Value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                if (DotNetLabel(raw) is { } l) yield return l;
    }

    public static string? DotNetLabel(string tfm)
    {
        var t = tfm.Trim().ToLowerInvariant();
        if (t.StartsWith("$(")) return null; // propiedad MSBuild sin resolver
        if (Regex.Match(t, @"^v(\d+(?:\.\d+)*)$") is { Success: true } fx) return $".NET Framework {fx.Groups[1].Value}";
        if (Regex.Match(t, @"^netcoreapp(\d+\.\d+)") is { Success: true } core) return $".NET Core {core.Groups[1].Value}";
        if (Regex.Match(t, @"^netstandard(\d+\.\d+)") is { Success: true } std) return $".NET Standard {std.Groups[1].Value}";
        if (Regex.Match(t, @"^net(\d+)\.(\d+)") is { Success: true } net) return $".NET {net.Groups[1].Value}";
        if (Regex.Match(t, @"^net(\d)(\d)(\d)?$") is { Success: true } old)
            return $".NET Framework {old.Groups[1].Value}.{old.Groups[2].Value}{(old.Groups[3].Success ? "." + old.Groups[3].Value : "")}";
        return null;
    }

    [GeneratedRegex(@"<(java\.version|maven\.compiler\.(?:source|release|target)|release|source)>\s*(1\.\d+|\d+)\s*</\1>", RegexOptions.IgnoreCase)]
    private static partial Regex JavaTag();
    [GeneratedRegex(@"(?:sourceCompatibility\s*=\s*['""]?(?:JavaVersion\.VERSION_)?|languageVersion\.set\(\s*JavaLanguageVersion\.of\(|JavaLanguageVersion\.of\()\s*['""]?(1[._]\d+|\d+)")]
    private static partial Regex GradleJava();

    public static string? JavaVersion(string text)
    {
        var m = JavaTag().Match(text);
        var v = m.Success ? m.Groups[2].Value : GradleJava().Match(text) is { Success: true } g ? g.Groups[1].Value.Replace('_', '.') : null;
        return v is null ? null : v.StartsWith("1.") ? v[2..] : v; // 1.8 → 8
    }

    [GeneratedRegex(@"spring-boot-starter-parent</artifactId>\s*<version>\s*([^<\s]+)", RegexOptions.IgnoreCase)]
    private static partial Regex SpringParent();
    [GeneratedRegex(@"org\.springframework\.boot['""]?\)?\s*version\s*['""]([^'""]+)")]
    private static partial Regex SpringGradle();

    public static string? SpringBootVersion(string text)
    {
        if (SpringParent().Match(text) is { Success: true } p) return p.Groups[1].Value;
        if (SpringGradle().Match(text) is { Success: true } g) return g.Groups[1].Value;
        return text.Contains("spring-boot", StringComparison.OrdinalIgnoreCase) ? "" : null;
    }

    [GeneratedRegex(@"requires-python\s*=\s*['""]([^'""]+)['""]")]
    private static partial Regex RequiresPython();

    /// <summary>"^17.2.1" → "17.2.1", "~4.0" → "4.0", ">=18" → "≥18".</summary>
    public static string? CleanVersion(string v)
    {
        v = v.Trim().TrimStart('v', 'V');
        if (v.Length == 0 || v.StartsWith("file:") || v.StartsWith("git") || v.Contains('/')) return null;
        if (v.StartsWith(">=")) return "≥" + v[2..].Trim();
        return v.TrimStart('^', '~', '=').Trim();
    }
}
