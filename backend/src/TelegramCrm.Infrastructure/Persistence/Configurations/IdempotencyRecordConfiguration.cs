using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Maps <see cref="IdempotencyRecord"/> (v0.4.0-contract §2.2).
/// </summary>
/// <remarks>
/// The primary key is the reservation itself: <c>(TenantId, Scope, Key)</c> is what makes two concurrent requests
/// with one key collapse into one application and one replay. There is no surrogate key involvement in the
/// guarantee — <c>Id</c> exists only because the domain base type requires it, and is kept unique for hygiene.
/// The tenant column is the leading key column, so it also serves the tenant-filtered reads.
/// </remarks>
public sealed class IdempotencyRecordConfiguration : IEntityTypeConfiguration<IdempotencyRecord>
{
    public void Configure(EntityTypeBuilder<IdempotencyRecord> builder)
    {
        EntityMapping.MapBase(builder, "IdempotencyRecords");

        builder.HasKey(e => new { e.TenantId, e.Scope, e.Key });
        builder.Property(e => e.Id).ValueGeneratedNever();
        builder.HasIndex(e => e.Id).IsUnique();

        builder.Property(e => e.TenantId).IsRequired();
        builder.Property(e => e.Scope).IsRequired().HasMaxLength(40);
        builder.Property(e => e.Key).IsRequired().HasMaxLength(128);
        builder.Property(e => e.RequestHash).IsRequired().HasMaxLength(64);
        builder.Property(e => e.StatusCode).IsRequired();
        builder.Property(e => e.ResponseJson).IsRequired().HasColumnType("jsonb");
        builder.Property(e => e.ExpiresAt).IsRequired();

        // Sweeper index: every call deletes at most MaxPurgePerCall rows older than «now».
        builder.HasIndex(e => e.ExpiresAt);
    }
}
