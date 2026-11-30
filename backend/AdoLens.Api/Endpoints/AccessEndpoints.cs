using System.Security.Claims;
using AdoLens.Api.Models;
using AdoLens.Api.Services;

namespace AdoLens.Api.Endpoints;

/// <summary>Gestión masiva de accesos. Únicas rutas de la app que modifican Azure DevOps.</summary>
public static class AccessEndpoints
{
    public static void MapAccess(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/access").RequireAuthorization();

        g.MapGet("/{orgId:guid}/groups", (Guid orgId, string projectIds, ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
        {
            var ids = projectIds.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
            if (ids.Count is 0 or > 300 || ids.Any(i => !Guid.TryParse(i, out _))) return Task.FromResult(Results.BadRequest());
            return Run(async () => await s.GetAccessGroupsAsync(p.UserId(), orgId, ids, ct));
        });

        g.MapGet("/{orgId:guid}/subjects", (Guid orgId, string q, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => Run(async () => await s.SearchSubjectsAsync(p.UserId(), orgId, q ?? "", ct)));

        g.MapGet("/{orgId:guid}/subject-groups", (Guid orgId, string descriptor, ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
            DevOpsService.IsDescriptor(descriptor)
                ? Run(async () => await s.GetSubjectGroupsAsync(p.UserId(), orgId, descriptor, ct))
                : Task.FromResult(Results.BadRequest()));

        g.MapPost("/{orgId:guid}/plan", (Guid orgId, AccessPlanRequest req, ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
        {
            if (req.Action is not ("add" or "remove") || req.Subjects.Count is 0 or > DevOpsService.MaxPlanSubjects || req.Targets.Count is 0 or > 500
                || req.Targets.Any(t => !DevOpsService.IsDescriptor(t.GroupDescriptor)))
                return Task.FromResult(Results.BadRequest());
            return Run(async () => await s.PlanAccessAsync(p.UserId(), orgId, req, ct));
        });

        g.MapPost("/{orgId:guid}/apply", (Guid orgId, AccessApplyRequest req, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => Run(async () => await s.ApplyAccessAsync(p.UserId(), orgId, req, ct)));

        g.MapGet("/history", (Guid? orgId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetAccessHistoryAsync(p.UserId(), orgId, ct));

        g.MapPost("/history/{batchId:guid}/undo", (Guid batchId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => Run(async () => await s.UndoAccessBatchAsync(p.UserId(), batchId, ct)));
    }

    private static async Task<IResult> Run<T>(Func<Task<T?>> fn) where T : class
    {
        try
        {
            var r = await fn();
            return r is null ? Results.NotFound() : Results.Ok(r);
        }
        catch (ArgumentException ex) { return Results.Problem(ex.Message, statusCode: 400); }
        catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
    }
}
