using System.Net.Mail;
using System.Security.Claims;
using AdoLens.Api.Data;
using AdoLens.Api.Models;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace AdoLens.Api.Endpoints;

public static class AuthEndpoints
{
    public static Guid UserId(this ClaimsPrincipal p) => Guid.Parse(p.FindFirstValue(ClaimTypes.NameIdentifier)!);

    public static void MapAuth(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth");

        g.MapPost("/register", async (RegisterRequest req, AppDbContext db, IPasswordHasher<AppUser> hasher,
            HttpContext http) =>
        {
            var email = (req.Email ?? "").Trim().ToLowerInvariant();
            var name = (req.DisplayName ?? "").Trim();
            var errors = new Dictionary<string, string[]>();
            if (!MailAddress.TryCreate(email, out _)) errors["email"] = ["Email no válido."];
            if (name.Length is < 2 or > 128) errors["displayName"] = ["El nombre debe tener entre 2 y 128 caracteres."];
            if (!IsStrong(req.Password)) errors["password"] = ["Mínimo 10 caracteres con mayúscula, minúscula y número."];
            if (errors.Count > 0) return Results.ValidationProblem(errors);
            if (await db.Users.AnyAsync(u => u.Email == email))
                return Results.Problem("Ya existe un usuario con ese email.", statusCode: 409);

            var user = new AppUser { Email = email, DisplayName = name };
            user.PasswordHash = hasher.HashPassword(user, req.Password);
            db.Users.Add(user);
            await db.SaveChangesAsync();
            await SignIn(http, user);
            return Results.Ok(new UserDto(user.Id, user.Email, user.DisplayName));
        }).RequireRateLimiting("auth");

        g.MapPost("/login", async (LoginRequest req, AppDbContext db, IPasswordHasher<AppUser> hasher, HttpContext http) =>
        {
            var email = (req.Email ?? "").Trim().ToLowerInvariant();
            var user = await db.Users.FirstOrDefaultAsync(u => u.Email == email);
            if (user is null || hasher.VerifyHashedPassword(user, user.PasswordHash, req.Password ?? "") == PasswordVerificationResult.Failed)
                return Results.Problem("Credenciales incorrectas.", statusCode: 401);
            await SignIn(http, user);
            return Results.Ok(new UserDto(user.Id, user.Email, user.DisplayName));
        }).RequireRateLimiting("auth");

        g.MapPost("/logout", async (HttpContext http) =>
        {
            await http.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.NoContent();
        });

        g.MapGet("/me", async (ClaimsPrincipal p, AppDbContext db) =>
        {
            var user = await db.Users.FindAsync(p.UserId());
            return user is null ? Results.Unauthorized() : Results.Ok(new UserDto(user.Id, user.Email, user.DisplayName));
        }).RequireAuthorization();
    }

    private static bool IsStrong(string? p) =>
        p is { Length: >= 10 } && p.Any(char.IsUpper) && p.Any(char.IsLower) && p.Any(char.IsDigit);

    private static Task SignIn(HttpContext http, AppUser user)
    {
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim(ClaimTypes.Email, user.Email),
            new Claim(ClaimTypes.Name, user.DisplayName)
        ], CookieAuthenticationDefaults.AuthenticationScheme);
        return http.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity),
            new AuthenticationProperties { IsPersistent = true });
    }
}
