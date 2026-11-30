using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using AdoLens.Api.Data;
using AdoLens.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace AdoLens.Api.Services;

/// <summary>
/// Gestión masiva de accesos: alta/baja de usuarios (o grupos de Entra ID) en grupos de proyecto.
/// Flujo: plan (sólo lectura, calcula qué cambiaría) → aplicar (por lotes, con registro) → deshacer.
/// </summary>
public partial class DevOpsService
{
    public const int MaxPlanCells = 20000;
    public const int MaxPlanSubjects = 5000;
    public const int MaxApplyOps = 50;
    private static readonly string[] Licenses = ["stakeholder", "express", "advanced", "earlyAdopter"];

    [GeneratedRegex(@"^[A-Za-z]{2,12}\.[A-Za-z0-9+/=_\-]{8,}$")]
    private static partial Regex DescriptorRegex();
    [GeneratedRegex(@"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
    private static partial Regex EmailRegex();

    public static bool IsDescriptor(string s) => DescriptorRegex().IsMatch(s);

    /// <summary>Grupos que no admiten miembros directos (se calculan automáticamente).</summary>
    private static bool IsComputedGroup(string? name)
        => name is not null && name.EndsWith("Valid Users", StringComparison.OrdinalIgnoreCase);

    // ---------------------------------------------------------------- lectura de apoyo

    public async Task<List<AccessProjectGroupsDto>?> GetAccessGroupsAsync(Guid userId, Guid orgId, List<string> projectIds,
        CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var projects = (await ProjectsOfAsync(o, ct)).ToDictionary(p => p.Id, StringComparer.OrdinalIgnoreCase);
        var res = await ParallelSelect<string, AccessProjectGroupsDto>(projectIds.Where(projects.ContainsKey).Distinct(), MaxParallelPerOrg, async pid =>
        {
            var name = projects[pid].Name;
            try { return [new AccessProjectGroupsDto(pid, name, await ProjectGroupsAsync(o, pid, ct), null)]; }
            catch (DevOpsException ex) { return [new AccessProjectGroupsDto(pid, name, [], ex.Message)]; }
        }, ct);
        return res.OrderBy(p => p.ProjectName, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private Task<List<AccessGroupDto>> ProjectGroupsAsync(OrgCtx o, string projectId, CancellationToken ct)
        => Cached($"pgroups:{K(o.Ref.Id)}:{projectId}", TimeSpan.FromMinutes(10), async () =>
        {
            var scope = await client.ScopeDescriptorAsync(o.Ref.Name, projectId, o.Pat, ct);
            if (scope is null) return new List<AccessGroupDto>();
            return (await client.GroupsInScopeAsync(o.Ref.Name, scope, o.Pat, ct))
                .Select(g => new AccessGroupDto(g.Str("descriptor") ?? "", g.Str("displayName") ?? g.Str("principalName") ?? "",
                    g.Str("description")))
                .Where(g => g.Descriptor != "" && !IsComputedGroup(g.Name))
                .OrderBy(g => g.Name, StringComparer.OrdinalIgnoreCase).ToList();
        });

    /// <summary>Busca usuarios y grupos (Entra ID incluido). Si la búsqueda Graph falla, filtra los usuarios de la organización.</summary>
    public async Task<List<AccessSubjectDto>?> SearchSubjectsAsync(Guid userId, Guid orgId, string q, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        q = q.Trim();
        if (q.Length < 2) return [];
        try
        {
            return (await client.SubjectQueryAsync(o.Ref.Name, q, o.Pat, ct))
                .Select(MapSubject).Where(s => s.Descriptor is not null && !s.Descriptor.StartsWith("svc.", StringComparison.OrdinalIgnoreCase))
                .Take(25).ToList();
        }
        catch (DevOpsException ex)
        {
            log.LogInformation("subjectquery no disponible en {Org}: {Msg}", o.Ref.Name, ex.Message);
            var t = q.ToLowerInvariant();
            return (await UsersOfAsync(o, ct))
                .Where(u => new[] { u.DisplayName, u.Email, u.PrincipalName }.Any(x => x?.ToLowerInvariant().Contains(t) == true))
                .Take(25).Select(u => new AccessSubjectDto(u.Descriptor, u.DisplayName, u.Email ?? u.PrincipalName, "user", u.Origin))
                .ToList();
        }
    }

    private static AccessSubjectDto MapSubject(JsonElement s)
    {
        var kind = string.Equals(s.Str("subjectKind"), "group", StringComparison.OrdinalIgnoreCase) ? "group" : "user";
        return new AccessSubjectDto(s.Str("descriptor"), s.Str("displayName") ?? s.Str("principalName") ?? "",
            s.Str("mailAddress") ?? (kind == "user" ? s.Str("principalName") : s.Str("principalName")), kind, s.Str("origin"));
    }

    /// <summary>Grupos de proyecto de los que un usuario o grupo es miembro directo (para «Igual que…» y bajas).</summary>
    public async Task<List<SubjectGroupDto>?> GetSubjectGroupsAsync(Guid userId, Guid orgId, string descriptor, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var projects = (await ProjectsOfAsync(o, ct))
            .GroupBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First().Id, StringComparer.OrdinalIgnoreCase);
        var direct = await client.MembershipsUpAsync(o.Ref.Name, descriptor, o.Pat, ct);
        var groups = await ParallelSelect<string, SubjectGroupDto>(direct, MaxParallelPerOrg, async d =>
        {
            var g = await GroupInfoAsync(o, d, ct);
            return g is null || g.ProjectName is null || IsComputedGroup(g.DisplayName)
                ? []
                : [new SubjectGroupDto(g.Descriptor, g.DisplayName, projects.GetValueOrDefault(g.ProjectName), g.ProjectName, g.Description)];
        }, ct);
        return groups.OrderBy(g => g.ProjectName, StringComparer.OrdinalIgnoreCase).ThenBy(g => g.GroupName).ToList();
    }

    // ---------------------------------------------------------------- plan

    public async Task<AccessPlanDto?> PlanAccessAsync(Guid userId, Guid orgId, AccessPlanRequest req, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        var remove = req.Action == "remove";
        var warnings = new List<string>();

        // 1) Resolver sujetos: descriptor directo, email / UPN, o nombre exacto.
        var users = await UsersOfAsync(o, ct);
        var inputs = req.Subjects.Select(s => s.Trim()).Where(s => s.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        // Los descriptores de usuarios de la organización se resuelven con la lista ya cacheada; el resto (grupos de Entra…) con subjectlookup.
        var known = users.Where(u => u.Descriptor is not null).GroupBy(u => u.Descriptor!).ToDictionary(g => g.Key, g => g.First());
        var byDescriptor = inputs.Where(i => IsDescriptor(i) && !known.ContainsKey(i)).ToList();
        var looked = byDescriptor.Count == 0 ? new Dictionary<string, JsonElement>()
            : (await client.SubjectLookupAsync(o.Ref.Name, byDescriptor, o.Pat, ct)).ToDictionary(x => x.Descriptor, x => x.Subject);

        var subjects = inputs.Select(input =>
        {
            if (known.TryGetValue(input, out var ku))
                return new PlanSubjectDto(input, input, ku.DisplayName, ku.Email ?? ku.PrincipalName, "user", "ok", null);
            if (IsDescriptor(input))
            {
                if (looked.TryGetValue(input, out var s))
                {
                    var m = MapSubject(s);
                    return new PlanSubjectDto(input, input, m.Name, m.Email, m.Kind, "ok", null);
                }
                return new PlanSubjectDto(input, null, input, null, "user", "notFound", "Descriptor no encontrado en la organización.");
            }
            var t = input.ToLowerInvariant();
            var hit = users.FirstOrDefault(u => string.Equals(u.Email, t, StringComparison.OrdinalIgnoreCase)
                                             || string.Equals(u.PrincipalName, t, StringComparison.OrdinalIgnoreCase));
            if (hit is null)
            {
                var byName = users.Where(u => string.Equals(u.DisplayName, input, StringComparison.OrdinalIgnoreCase)).ToList();
                if (byName.Count == 1) hit = byName[0];
                else if (byName.Count > 1)
                    return new PlanSubjectDto(input, null, input, null, "user", "ambiguous", $"{byName.Count} usuarios con ese nombre: usa el email.");
            }
            if (hit is not null)
                return hit.Descriptor is null
                    ? new PlanSubjectDto(input, null, hit.DisplayName, hit.Email, "user", "notFound", "El usuario no tiene descriptor Graph.")
                    : new PlanSubjectDto(input, hit.Descriptor, hit.DisplayName, hit.Email ?? hit.PrincipalName, "user", "ok", null);
            return EmailRegex().IsMatch(input) && !remove
                ? new PlanSubjectDto(input, null, input, input, "user", "notInOrg", "No está en la organización: se puede invitar.")
                : new PlanSubjectDto(input, null, input, null, "user", "notFound",
                    EmailRegex().IsMatch(input) ? "No está en la organización." : "No se encuentra: usa el email o búscalo.");
        }).ToList();

        var targets = req.Targets.DistinctBy(t => t.GroupDescriptor).ToList();
        if (subjects.Count * targets.Count > MaxPlanCells)
            throw new ArgumentException($"Demasiados cambios ({subjects.Count} × {targets.Count}). Máximo {MaxPlanCells} por operación.");

        // 2) Miembros directos actuales de cada grupo destino (sin caché: queremos el estado real).
        var members = new ConcurrentDictionary<string, HashSet<string>?>();
        await Parallel.ForEachAsync(targets, new ParallelOptions { MaxDegreeOfParallelism = MaxParallelPerOrg, CancellationToken = ct },
            async (t, _) =>
            {
                try { members[t.GroupDescriptor] = (await client.MembershipsDownAsync(o.Ref.Name, t.GroupDescriptor, o.Pat, ct)).ToHashSet(); }
                catch (DevOpsException ex)
                {
                    members[t.GroupDescriptor] = null;
                    lock (warnings) warnings.Add($"{t.ProjectName} › {t.GroupName}: {ex.Message}");
                }
            });

        var cells = new List<PlanCellDto>();
        for (var si = 0; si < subjects.Count; si++)
        for (var ti = 0; ti < targets.Count; ti++)
        {
            var s = subjects[si];
            var set = members.GetValueOrDefault(targets[ti].GroupDescriptor);
            string state;
            if (set is null) state = "error";
            else if (s.Status == "notInOrg") state = "invite";
            else if (s.Descriptor is null) continue;
            else if (remove) state = set.Contains(s.Descriptor) ? "remove" : "notMember";
            else state = set.Contains(s.Descriptor) ? "member" : "add";
            cells.Add(new PlanCellDto(si, ti, state));
        }
        return new AccessPlanDto(remove ? "remove" : "add", subjects, targets, cells, warnings);
    }

    // ---------------------------------------------------------------- aplicar

    public async Task<AccessApplyResultDto?> ApplyAccessAsync(Guid userId, Guid orgId, AccessApplyRequest req, CancellationToken ct)
    {
        var o = (await LoadOrgsAsync(userId, orgId, ct)).FirstOrDefault();
        if (o is null) return null;
        if (req.Ops.Count is 0 or > MaxApplyOps) throw new ArgumentException($"Entre 1 y {MaxApplyOps} operaciones por llamada.");
        if (req.Ops.Any(op => op.Action is not ("add" or "remove") || !IsDescriptor(op.GroupDescriptor)
                              || (op.SubjectDescriptor is not null && !IsDescriptor(op.SubjectDescriptor))
                              || (op.SubjectDescriptor is null && (op.Action != "add" || op.InviteEmail is null || !EmailRegex().IsMatch(op.InviteEmail)))))
            throw new ArgumentException("Operación no válida.");
        var license = req.License ?? "stakeholder";
        if (!Licenses.Contains(license)) throw new ArgumentException("Licencia no válida.");

        // Lote: se reutiliza el existente si el cliente envía las operaciones en varios trozos.
        var batch = req.BatchId is { } bid
            ? await db.AccessBatches.FirstOrDefaultAsync(b => b.Id == bid && b.UserId == userId && b.OrgId == orgId, ct)
            : null;
        if (req.BatchId is not null && batch is null) throw new ArgumentException("Lote no encontrado.");
        if (batch is null)
        {
            batch = new AccessBatch
            {
                UserId = userId, OrgId = orgId, OrgName = o.Ref.Label,
                Kind = req.Kind is "add" or "remove" or "clone" ? req.Kind : "add",
            };
            db.AccessBatches.Add(batch);
        }

        // 1) Invitaciones (una por email, antes de las altas que dependen de ellas).
        var invited = new Dictionary<string, (string? Descriptor, string? Error)>(StringComparer.OrdinalIgnoreCase);
        foreach (var email in req.Ops.Where(x => x.SubjectDescriptor is null).Select(x => x.InviteEmail!).Distinct(StringComparer.OrdinalIgnoreCase))
            invited[email] = await InviteAsync(o, email, license, ct);
        if (invited.Count > 0) cache.Remove($"users:{K(o.Ref.Id)}");

        // 2) Miembros actuales de cada grupo afectado (una lectura por grupo, no por operación).
        var snapshot = await MemberSnapshotAsync(o, req.Ops.Select(x => x.GroupDescriptor), ct);

        // 3) Altas / bajas en paralelo moderado.
        var results = new AccessOpResultDto[req.Ops.Count];
        var rows = new AccessOperation[req.Ops.Count];
        await Parallel.ForEachAsync(Enumerable.Range(0, req.Ops.Count),
            new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = ct }, async (i, _) =>
            {
                var op = req.Ops[i];
                var subject = op.SubjectDescriptor;
                string status; string? error = null;
                if (subject is null && invited.TryGetValue(op.InviteEmail!, out var inv))
                {
                    subject = inv.Descriptor;
                    error = inv.Error;
                }
                if (subject is null) status = "error";
                else (status, error) = await ChangeMembershipAsync(o, op.Action, subject, op.GroupDescriptor, snapshot, ct);

                results[i] = new AccessOpResultDto(i, status, error, subject);
                rows[i] = new AccessOperation
                {
                    BatchId = batch.Id, Action = op.Action, SubjectDescriptor = subject ?? op.InviteEmail ?? "",
                    SubjectName = Cut(op.SubjectName, 256), GroupDescriptor = op.GroupDescriptor, GroupName = Cut(op.GroupName, 256),
                    ProjectName = Cut(op.ProjectName, 256), Status = status, Error = error, Invited = op.SubjectDescriptor is null,
                };
            });

        db.AccessOperations.AddRange(rows);
        await db.SaveChangesAsync(ct);
        InvalidateAccessCaches(o, req.Ops.Select(x => x.SubjectDescriptor).Concat(results.Select(r => r.SubjectDescriptor)));
        log.LogInformation("Accesos: lote {Batch} en {Org}: {Ok} ok, {Err} errores", batch.Id, o.Ref.Name,
            results.Count(r => r.Status != "error"), results.Count(r => r.Status == "error"));
        return new AccessApplyResultDto(batch.Id, results.ToList());
    }

    private static string Cut(string s, int n) => s.Length <= n ? s : s[..n];

    private async Task<(string? Descriptor, string? Error)> InviteAsync(OrgCtx o, string email, string license, CancellationToken ct)
    {
        try
        {
            var r = await client.AddUserEntitlementAsync(o.Ref.Name, email, license, o.Pat, ct);
            var desc = r.Str("userEntitlement", "user", "descriptor") ?? r.Str("operationResult", "result", "user", "descriptor");
            if (desc is not null) return (desc, null);
            var err = r.Prop("operationResult", "errors") is { ValueKind: JsonValueKind.Array } errs
                ? string.Join("; ", errs.EnumerateArray().Select(e => e.Str("value") ?? e.ToString()))
                : null;
            // Puede que ya existiera: lo buscamos en la lista de usuarios recién leída.
            cache.Remove($"users:{K(o.Ref.Id)}");
            var existing = (await UsersOfAsync(o, ct)).FirstOrDefault(u =>
                string.Equals(u.Email, email, StringComparison.OrdinalIgnoreCase) || string.Equals(u.PrincipalName, email, StringComparison.OrdinalIgnoreCase));
            return existing?.Descriptor is { } d ? (d, null) : (null, "No se pudo invitar: " + (err ?? "respuesta sin usuario."));
        }
        catch (DevOpsException ex) { return (null, "No se pudo invitar: " + ex.Message); }
    }

    private async Task<Dictionary<string, HashSet<string>?>> MemberSnapshotAsync(OrgCtx o, IEnumerable<string> groups, CancellationToken ct)
    {
        var res = new ConcurrentDictionary<string, HashSet<string>?>();
        await Parallel.ForEachAsync(groups.Distinct(), new ParallelOptions { MaxDegreeOfParallelism = MaxParallelPerOrg, CancellationToken = ct },
            async (g, _) =>
            {
                // Si no se puede leer, se intenta igualmente el cambio (PUT/DELETE son idempotentes).
                try { res[g] = (await client.MembershipsDownAsync(o.Ref.Name, g, o.Pat, ct)).ToHashSet(); }
                catch (DevOpsException) { res[g] = null; }
            });
        return new Dictionary<string, HashSet<string>?>(res);
    }

    private async Task<(string Status, string? Error)> ChangeMembershipAsync(OrgCtx o, string action, string subject, string group,
        Dictionary<string, HashSet<string>?> snapshot, CancellationToken ct)
    {
        try
        {
            var current = snapshot.GetValueOrDefault(group);
            var isMember = current?.Contains(subject);
            if (action == "add")
            {
                if (isMember == true) return ("already", null);
                await client.AddMembershipAsync(o.Ref.Name, subject, group, o.Pat, ct);
            }
            else
            {
                if (isMember == false) return ("already", null);
                await client.RemoveMembershipAsync(o.Ref.Name, subject, group, o.Pat, ct);
            }
            return ("done", null);
        }
        catch (DevOpsException ex) when (action == "remove" && ex.Status == System.Net.HttpStatusCode.NotFound) { return ("already", null); }
        catch (DevOpsException ex)
        {
            var msg = ex.Status == System.Net.HttpStatusCode.Forbidden
                ? "Sin permiso: el dueño del PAT debe ser administrador del proyecto y el PAT necesitar Graph (Read & manage)."
                : ex.Message;
            return ("error", msg);
        }
        catch (HttpRequestException ex) { return ("error", ex.Message); }
    }

    private void InvalidateAccessCaches(OrgCtx o, IEnumerable<string?> subjects)
    {
        var k = K(o.Ref.Id);
        foreach (var s in subjects.Where(s => s is not null).Distinct()) cache.Remove($"parents:{k}:{s}");
        // Los administradores de proyecto se cachean por proyecto; bastan 30 min, pero si se tocó «Project Administrators» conviene verlo ya.
        foreach (var p in cache is Microsoft.Extensions.Caching.Memory.MemoryCache mc ? mc.Keys.OfType<string>().Where(x => x.StartsWith($"admins:{k}:")).ToList() : [])
            cache.Remove(p);
    }

    // ---------------------------------------------------------------- historial y deshacer

    public async Task<List<AccessBatchDto>> GetAccessHistoryAsync(Guid userId, Guid? orgId, CancellationToken ct)
    {
        var q = db.AccessBatches.AsNoTracking().Include(b => b.Operations).Where(b => b.UserId == userId);
        if (orgId is not null) q = q.Where(b => b.OrgId == orgId);
        var list = await q.OrderByDescending(b => b.CreatedAt).Take(50).ToListAsync(ct);
        return list.Select(ToDto).ToList();
    }

    private static AccessBatchDto ToDto(AccessBatch b) => new(b.Id, b.OrgId, b.OrgName, b.Kind, b.CreatedAt, b.UndoneAt, b.UndoOfBatchId,
        b.Operations.Count(x => x.Status == "done"), b.Operations.Count(x => x.Status == "already"), b.Operations.Count(x => x.Status == "error"),
        b.Operations.OrderBy(x => x.ProjectName).ThenBy(x => x.GroupName).ThenBy(x => x.SubjectName)
            .Select(x => new AccessOpDto(x.Action, x.SubjectName, x.ProjectName, x.GroupName, x.Status, x.Error, x.Invited)).ToList());

    /// <summary>
    /// Revierte sólo los cambios reales del lote (status «done»): lo que ya existía antes no se toca.
    /// Los usuarios invitados siguen en la organización; sólo se les quitan los grupos.
    /// </summary>
    public async Task<AccessBatchDto?> UndoAccessBatchAsync(Guid userId, Guid batchId, CancellationToken ct)
    {
        var batch = await db.AccessBatches.Include(b => b.Operations)
            .FirstOrDefaultAsync(b => b.Id == batchId && b.UserId == userId, ct);
        if (batch is null) return null;
        if (batch.UndoneAt is not null) throw new ArgumentException("Este lote ya se deshizo.");
        if (batch.Kind == "undo") throw new ArgumentException("No se puede deshacer un «deshacer».");
        var o = (await LoadOrgsAsync(userId, batch.OrgId, ct)).FirstOrDefault()
                ?? throw new ArgumentException("La organización ya no existe.");

        var undo = new AccessBatch { UserId = userId, OrgId = batch.OrgId, OrgName = batch.OrgName, Kind = "undo", UndoOfBatchId = batch.Id };
        db.AccessBatches.Add(undo);
        var toRevert = batch.Operations.Where(x => x.Status == "done" && IsDescriptor(x.SubjectDescriptor)).ToList();
        var rows = new ConcurrentBag<AccessOperation>();
        var snapshot = await MemberSnapshotAsync(o, toRevert.Select(x => x.GroupDescriptor), ct);
        await Parallel.ForEachAsync(toRevert, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = ct }, async (x, _) =>
        {
            var action = x.Action == "add" ? "remove" : "add";
            var (status, error) = await ChangeMembershipAsync(o, action, x.SubjectDescriptor, x.GroupDescriptor, snapshot, ct);
            rows.Add(new AccessOperation
            {
                BatchId = undo.Id, Action = action, SubjectDescriptor = x.SubjectDescriptor, SubjectName = x.SubjectName,
                GroupDescriptor = x.GroupDescriptor, GroupName = x.GroupName, ProjectName = x.ProjectName, Status = status, Error = error,
            });
        });
        db.AccessOperations.AddRange(rows);
        batch.UndoneAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        InvalidateAccessCaches(o, toRevert.Select(x => (string?)x.SubjectDescriptor));
        undo.Operations = rows.ToList();
        return ToDto(undo);
    }
}
