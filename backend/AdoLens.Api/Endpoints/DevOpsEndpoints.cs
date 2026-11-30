using System.Security.Claims;
using AdoLens.Api.Services;

namespace AdoLens.Api.Endpoints;

/// <summary>Endpoints de lectura sobre Azure DevOps. orgId opcional: si se omite, se agregan todas.</summary>
public static class DevOpsEndpoints
{
    public static void MapDevOps(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api").RequireAuthorization();

        g.MapGet("/overview", (ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetOverviewAsync(p.UserId(), ct));

        g.MapGet("/projects", (Guid? orgId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetProjectsAsync(p.UserId(), orgId, ct));

        g.MapGet("/agents", (Guid? orgId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetAgentsAsync(p.UserId(), orgId, ct));

        g.MapGet("/runs", (Guid? orgId, int? perProject, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetRunsAsync(p.UserId(), orgId, perProject ?? 20, ct));

        g.MapGet("/runs/{orgId:guid}/{projectId}/{buildId:int}", async (Guid orgId, string projectId, int buildId,
            ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var d = await s.GetRunDetailsAsync(p.UserId(), orgId, projectId, buildId, ct);
                return d is null ? Results.NotFound() : Results.Ok(d);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/runs/{orgId:guid}/{projectId}/{buildId:int}/logs/{logId:int}", async (Guid orgId, string projectId,
            int buildId, int logId, int? tail, ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var l = await s.GetRunLogAsync(p.UserId(), orgId, projectId, buildId, logId, tail ?? 200, ct);
                return l is null ? Results.NotFound() : Results.Ok(l);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/releases/{orgId:guid}/{projectId}/{releaseId:int}/{environmentId:int}", async (Guid orgId,
            string projectId, int releaseId, int environmentId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var d = await s.GetReleaseDetailsAsync(p.UserId(), orgId, projectId, releaseId, environmentId, ct);
                return d is null ? Results.NotFound() : Results.Ok(d);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/releases/{orgId:guid}/{projectId}/{releaseId:int}/{environmentId:int}/logs", async (Guid orgId,
            string projectId, int releaseId, int environmentId, string key, int? tail, ClaimsPrincipal p, DevOpsService s,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _) || key.Length > 100) return Results.BadRequest();
            try
            {
                var l = await s.GetReleaseLogAsync(p.UserId(), orgId, projectId, releaseId, environmentId, key, tail ?? 200, ct);
                return l is null ? Results.NotFound() : Results.Ok(l);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/analytics", (Guid? orgId, int? days, string? tz, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetAnalyticsAsync(p.UserId(), orgId, days ?? 7, tz, ct));

        g.MapGet("/topology", (Guid? orgId, bool? refresh, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetTopologyAsync(p.UserId(), orgId, refresh ?? false, ct));

        g.MapGet("/service-connections", (Guid? orgId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetServiceConnectionsAsync(p.UserId(), orgId, ct));

        g.MapGet("/files/search", async (string? pattern, Guid? orgId, bool? content, bool? refresh, ClaimsPrincipal p,
            DevOpsService s, CancellationToken ct) =>
        {
            pattern = pattern?.Trim();
            if (string.IsNullOrEmpty(pattern) || pattern.Length > 200 || pattern.Trim('*', '?', '/', ',', ' ', '.').Length == 0)
                return Results.Problem("Indica un nombre o patrón de fichero, p. ej. metadatos.json o *.csproj.", statusCode: 400);
            return Results.Ok(await s.SearchFilesAsync(p.UserId(), orgId, pattern, content ?? false, refresh ?? false, ct));
        });

        g.MapGet("/projects/{orgId:guid}/{projectId}/pipelines", async (Guid orgId, string projectId, ClaimsPrincipal p,
            DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var d = await s.GetProjectPipelinesAsync(p.UserId(), orgId, projectId, ct);
                return d is null ? Results.NotFound() : Results.Ok(d);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/projects/{orgId:guid}/{projectId}/repos", async (Guid orgId, string projectId, ClaimsPrincipal p,
            DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var repos = await s.GetRepositoriesAsync(p.UserId(), orgId, projectId, ct);
                return repos is null ? Results.NotFound() : Results.Ok(repos);
            }
            catch (DevOpsException ex) { return Results.Problem(ex.Message, statusCode: 502); }
        });

        g.MapGet("/projects/{orgId:guid}/{projectId}/admins", async (Guid orgId, string projectId, ClaimsPrincipal p,
            DevOpsService s, CancellationToken ct) =>
        {
            if (!Guid.TryParse(projectId, out _)) return Results.BadRequest();
            try
            {
                var admins = await s.GetProjectAdminsAsync(p.UserId(), orgId, projectId, ct);
                return admins is null ? Results.NotFound() : Results.Ok(admins);
            }
            catch (DevOpsException ex)
            {
                return Results.Problem(ex.Message, statusCode: 502);
            }
        });

        g.MapGet("/users", (Guid? orgId, ClaimsPrincipal p, DevOpsService s, CancellationToken ct)
            => s.GetUsersAsync(p.UserId(), orgId, ct));

        g.MapGet("/users/{orgId:guid}/{userId}", async (Guid orgId, string userId, ClaimsPrincipal p, DevOpsService s,
            CancellationToken ct) =>
        {
            try
            {
                var d = await s.GetUserDetailAsync(p.UserId(), orgId, userId, ct);
                return d is null ? Results.NotFound() : Results.Ok(d);
            }
            catch (DevOpsException ex)
            {
                return Results.Problem(ex.Message, statusCode: 502);
            }
        });
    }
}
