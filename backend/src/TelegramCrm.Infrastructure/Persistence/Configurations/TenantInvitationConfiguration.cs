using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

public sealed class TenantInvitationConfiguration : IEntityTypeConfiguration<TenantInvitation>
{
    public void Configure(EntityTypeBuilder<TenantInvitation> builder)
    {
        EntityMapping.MapBase(builder, "TenantInvitations");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.TokenHash).IsRequired().HasMaxLength(64);
        builder.Property(e => e.Label).HasMaxLength(60);

        // v0.9.0 — optional access window (in days) granted to the accepted membership.
        builder.Property(e => e.AccessDurationDays);

        // v0.8.0-contract §3.2 — the exact code array the accepted membership receives. Stored as jsonb text like
        // every other JSON column in this schema; parsed and filtered against the catalogue at the service boundary.
        builder.Property(e => e.PermissionsJson)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue("[]");

        // The only way an accept request finds its row, and unique so one token can never resolve to two tenants.
        builder.HasIndex(e => e.TokenHash)
            .IsUnique()
            .HasDatabaseName("UX_TenantInvitations_TokenHash");

        // Partial: the open-invitation list and the §3.4 cap count only ever scan open rows, so the index stays the
        // size of the cap instead of the size of the accepted/revoked audit history. Supersedes the plain TenantId
        // index MapTenant declares for every tenant-owned entity (§3.3 deliberately ships no second one).
        builder.HasIndex(e => e.TenantId)
            .HasFilter("\"AcceptedAt\" IS NULL AND \"RevokedAt\" IS NULL")
            .HasDatabaseName("IX_TenantInvitations_TenantId_Open");

        builder.HasOne<Tenant>()
            .WithMany(t => t.Invitations)
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);

        // Restrict on both user FKs: deleting an account must not silently erase the shop's invitation audit.
        builder.HasOne<User>()
            .WithMany()
            .HasForeignKey(e => e.CreatedByUserId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<User>()
            .WithMany()
            .HasForeignKey(e => e.AcceptedByUserId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.ToTable(t =>
        {
            t.HasCheckConstraint(
                "CK_TenantInvitations_PermissionsJson_IsArray",
                "jsonb_typeof(\"PermissionsJson\") = 'array'");
            t.HasCheckConstraint(
                "CK_TenantInvitations_PermissionsJson_MaxItems",
                "CASE WHEN jsonb_typeof(\"PermissionsJson\") = 'array' THEN jsonb_array_length(\"PermissionsJson\") <= 16 ELSE false END");
            // Turns «we never store the raw token» into a database invariant: a 43-character base64url token cannot fit.
            t.HasCheckConstraint("CK_TenantInvitations_TokenHash_Hex64", "\"TokenHash\" ~ '^[0-9a-f]{64}$'");
            t.HasCheckConstraint("CK_TenantInvitations_ExpiresAfterCreated", "\"ExpiresAt\" > \"CreatedAt\"");
            t.HasCheckConstraint(
                "CK_TenantInvitations_AccessDurationDays",
                "\"AccessDurationDays\" IS NULL OR (\"AccessDurationDays\" >= 1 AND \"AccessDurationDays\" <= 3650)");
        });
    }
}
