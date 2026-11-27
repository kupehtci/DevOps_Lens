using System.Security.Claims;
using AdoLens.Api.Data;
using AdoLens.Api.Models;
using AdoLens.Api.Services;
using Microsoft.EntityFrameworkCore;

namespace AdoLens.Api.Endpoints;

public static class OrganizationEndpoints
{
    private static OrganizationDto ToDto(DevOpsOrganization o) => new(o.Id, o.Name, o.DisplayName, o.PatHint,
        o.PatExpiresAt, o.Color, o.CreatedAt, o.LastValidatedAt, o.IsValid, o.LastError);

    /// <summary>Sólo se aceptan colores hex #RRGGBB; cualquier otra cosa se descarta.</summary>
    private static string? NormalizeColor(string? c)
        => c is not null && System.Text.RegularExpressions.Regex.IsMatch(c, "^#[0-9a-fA-F]{6}$") ? c.ToLowerInvariant() : null;

    private static string Hint(string pat) => pat.Length <= 4 ? "****" : pat[^4..];

    private static string NormalizeOrgName(string raw)
    {
        // Acepta "miorg", "https://dev.azure.com/miorg" o "https://miorg.visualstudio.com".
        var s = (raw ?? "").Trim().TrimEnd('/');
        if (Uri.TryCreate(s, UriKind.Absolute, out var u))
        {
            if (u.Host.Equals("dev.azure.com", StringComparison.OrdinalIgnoreCase))
                s = u.AbsolutePath.Trim('/').Split('/')[0];
            else if (u.Host.EndsWith(".visualstudio.com", StringComparison.OrdinalIgnoreCase))
                s = u.Host.Split('.')[0];
        }
        return s;
    }

    public static void MapOrganizations(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/organizations").RequireAuthorization();

        g.MapGet("/", async (ClaimsPrincipal p, AppDbContext db) =>
            (await db.Organizations.AsNoTracking().Where(o => o.UserId == p.UserId())
                .OrderBy(o => o.Name).ToListAsync()).Select(ToDto));

        g.MapPost("/", async (CreateOrganizationRequest req, ClaimsPrincipal p, AppDbContext db,
            PatProtector protector, DevOpsService svc, CancellationToken ct) =>
        {
            var userId = p.UserId();
            var name = NormalizeOrgName(req.Name);
            if (!AzureDevOpsClient.IsValidOrgName(name))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["name"] = ["Nombre de organización no válido."] });
            if (string.IsNullOrWhiteSpace(req.Pat))
                return Results.ValidationProblem(new Dictionary<string, string[]> { ["pat"] = ["El PAT es obligatorio."] });
            if (await db.Organizations.AnyAsync(o => o.UserId == userId && o.Name == name, ct))
                return Results.Problem("Ya tienes añadida esa organización.", statusCode: 409);

            var pat = req.Pat.Trim();
            var (ok, error, _) = await svc.ValidateAsync(name, pat, ct);
            if (!ok) return Results.Problem($"No se pudo validar el PAT contra '{name}': {error}", statusCode: 400);

            var org = new DevOpsOrganization
            {
                UserId = userId, Name = name, DisplayName = string.IsNullOrWhiteSpace(req.DisplayName) ? null : req.DisplayName.Trim(),
                EncryptedPat = protector.Protect(pat, userId), PatHint = Hint(pat), PatExpiresAt = req.PatExpiresAt,
                Color = NormalizeColor(req.Color), IsValid = true, LastValidatedAt = DateTime.UtcNow
            };
            db.Organizations.Add(org);
            await db.SaveChangesAsync(ct);
            return Results.Ok(ToDto(org));
        });

        g.MapPut("/{id:guid}", async (Guid id, UpdateOrganizationRequest req, ClaimsPrincipal p, AppDbContext db,
            PatProtector protector, DevOpsService svc, CancellationToken ct) =>
        {
            var userId = p.UserId();
            var org = await db.Organizations.FirstOrDefaultAsync(o => o.Id == id && o.UserId == userId, ct);
            if (org is null) return Results.NotFound();

            if (!string.IsNullOrWhiteSpace(req.Pat))
            {
                var pat = req.Pat.Trim();
                var (ok, error, _) = await svc.ValidateAsync(org.Name, pat, ct);
                if (!ok) return Results.Problem($"El nuevo PAT no es válido: {error}", statusCode: 400);
                org.EncryptedPat = protector.Protect(pat, userId);
                org.PatHint = Hint(pat);
                org.IsValid = true;
                org.LastError = null;
                org.LastValidatedAt = DateTime.UtcNow;
            }
            org.DisplayName = string.IsNullOrWhiteSpace(req.DisplayName) ? null : req.DisplayName.Trim();
            org.PatExpiresAt = req.PatExpiresAt;
            org.Color = NormalizeColor(req.Color);
            await db.SaveChangesAsync(ct);
            DevOpsService.Invalidate(org.Id);
            return Results.Ok(ToDto(org));
        });

        g.MapDelete("/{id:guid}", async (Guid id, ClaimsPrincipal p, AppDbContext db, CancellationToken ct) =>
        {
            var n = await db.Organizations.Where(o => o.Id == id && o.UserId == p.UserId()).ExecuteDeleteAsync(ct);
            DevOpsService.Invalidate(id);
            return n == 0 ? Results.NotFound() : Results.NoContent();
        });

        g.MapPost("/{id:guid}/test", async (Guid id, ClaimsPrincipal p, AppDbContext db, PatProtector protector,
            DevOpsService svc, CancellationToken ct) =>
        {
            var userId = p.UserId();
            var org = await db.Organizations.FirstOrDefaultAsync(o => o.Id == id && o.UserId == userId, ct);
            if (org is null) return Results.NotFound();
            var (ok, error, user) = await svc.ValidateAsync(org.Name, protector.Unprotect(org.EncryptedPat, userId), ct);
            org.IsValid = ok;
            org.LastError = error;
            org.LastValidatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
            return Results.Ok(new { ok, error, user, organization = ToDto(org) });
        });
    }
}
