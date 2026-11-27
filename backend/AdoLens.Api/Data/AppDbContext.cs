using Microsoft.EntityFrameworkCore;

namespace AdoLens.Api.Data;

public class AppUser
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Email { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public List<DevOpsOrganization> Organizations { get; set; } = new();
}

public class DevOpsOrganization
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid UserId { get; set; }
    public AppUser? User { get; set; }

    /// <summary>Nombre de la organización tal como aparece en dev.azure.com/{Name}.</summary>
    public string Name { get; set; } = "";

    /// <summary>Alias opcional para mostrar en la UI.</summary>
    public string? DisplayName { get; set; }

    /// <summary>PAT cifrado con AES-GCM (nunca se devuelve al cliente).</summary>
    public string EncryptedPat { get; set; } = "";

    /// <summary>Últimos 4 caracteres del PAT para identificarlo.</summary>
    public string PatHint { get; set; } = "";

    public DateTime? PatExpiresAt { get; set; }
    public string? Color { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? LastValidatedAt { get; set; }
    public bool IsValid { get; set; }
    public string? LastError { get; set; }
}

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<AppUser> Users => Set<AppUser>();
    public DbSet<DevOpsOrganization> Organizations => Set<DevOpsOrganization>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<AppUser>(e =>
        {
            e.ToTable("users");
            e.HasIndex(x => x.Email).IsUnique();
            e.Property(x => x.Email).HasMaxLength(256).IsRequired();
            e.Property(x => x.DisplayName).HasMaxLength(128).IsRequired();
            e.Property(x => x.PasswordHash).IsRequired();
        });

        b.Entity<DevOpsOrganization>(e =>
        {
            e.ToTable("organizations");
            e.HasIndex(x => new { x.UserId, x.Name }).IsUnique();
            e.Property(x => x.Name).HasMaxLength(128).IsRequired();
            e.Property(x => x.DisplayName).HasMaxLength(128);
            e.Property(x => x.PatHint).HasMaxLength(8);
            e.Property(x => x.Color).HasMaxLength(16);
            e.HasOne(x => x.User).WithMany(u => u.Organizations)
                .HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        });
    }
}
