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

/// <summary>Lote de cambios de accesos aplicado desde la app (registro de auditoría).</summary>
public class AccessBatch
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid UserId { get; set; }
    public Guid OrgId { get; set; }
    public string OrgName { get; set; } = "";
    /// <summary>add | remove | undo</summary>
    public string Kind { get; set; } = "";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? UndoneAt { get; set; }
    public Guid? UndoOfBatchId { get; set; }
    public List<AccessOperation> Operations { get; set; } = new();
}

public class AccessOperation
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid BatchId { get; set; }
    /// <summary>add | remove</summary>
    public string Action { get; set; } = "";
    public string SubjectDescriptor { get; set; } = "";
    public string SubjectName { get; set; } = "";
    public string GroupDescriptor { get; set; } = "";
    public string GroupName { get; set; } = "";
    public string ProjectName { get; set; } = "";
    /// <summary>done (cambio real) | already (no hacía falta) | error</summary>
    public string Status { get; set; } = "";
    public string? Error { get; set; }
    public bool Invited { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<AppUser> Users => Set<AppUser>();
    public DbSet<DevOpsOrganization> Organizations => Set<DevOpsOrganization>();
    public DbSet<AccessBatch> AccessBatches => Set<AccessBatch>();
    public DbSet<AccessOperation> AccessOperations => Set<AccessOperation>();

    /// <summary>
    /// EnsureCreated no añade tablas a una base ya existente: las tablas de accesos se crean aquí de forma idempotente.
    /// </summary>
    public const string AccessTablesSql = """
        CREATE TABLE IF NOT EXISTS access_batches (
            "Id" uuid PRIMARY KEY, "UserId" uuid NOT NULL REFERENCES users("Id") ON DELETE CASCADE,
            "OrgId" uuid NOT NULL, "OrgName" varchar(128) NOT NULL, "Kind" varchar(16) NOT NULL,
            "CreatedAt" timestamp with time zone NOT NULL, "UndoneAt" timestamp with time zone NULL, "UndoOfBatchId" uuid NULL);
        CREATE INDEX IF NOT EXISTS "IX_access_batches_UserId_CreatedAt" ON access_batches ("UserId", "CreatedAt");
        CREATE TABLE IF NOT EXISTS access_operations (
            "Id" uuid PRIMARY KEY, "BatchId" uuid NOT NULL REFERENCES access_batches("Id") ON DELETE CASCADE,
            "Action" varchar(16) NOT NULL, "SubjectDescriptor" varchar(512) NOT NULL, "SubjectName" varchar(256) NOT NULL,
            "GroupDescriptor" varchar(512) NOT NULL, "GroupName" varchar(256) NOT NULL, "ProjectName" varchar(256) NOT NULL,
            "Status" varchar(16) NOT NULL, "Error" text NULL, "Invited" boolean NOT NULL,
            "CreatedAt" timestamp with time zone NOT NULL);
        CREATE INDEX IF NOT EXISTS "IX_access_operations_BatchId" ON access_operations ("BatchId");
        """;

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

        b.Entity<AccessBatch>(e =>
        {
            e.ToTable("access_batches");
            e.HasIndex(x => new { x.UserId, x.CreatedAt });
            e.Property(x => x.OrgName).HasMaxLength(128);
            e.Property(x => x.Kind).HasMaxLength(16);
            e.HasOne<AppUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Operations).WithOne().HasForeignKey(x => x.BatchId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<AccessOperation>(e =>
        {
            e.ToTable("access_operations");
            e.Property(x => x.Action).HasMaxLength(16);
            e.Property(x => x.Status).HasMaxLength(16);
            e.Property(x => x.SubjectDescriptor).HasMaxLength(512);
            e.Property(x => x.GroupDescriptor).HasMaxLength(512);
            e.Property(x => x.SubjectName).HasMaxLength(256);
            e.Property(x => x.GroupName).HasMaxLength(256);
            e.Property(x => x.ProjectName).HasMaxLength(256);
        });
    }
}
