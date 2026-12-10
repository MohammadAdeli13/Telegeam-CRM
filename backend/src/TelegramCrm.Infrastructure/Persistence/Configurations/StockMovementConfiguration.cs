using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>Mapping of the append-only stock ledger (v0.3.0-b7 §1.4).</summary>
public sealed class StockMovementConfiguration : IEntityTypeConfiguration<StockMovement>
{
    public void Configure(EntityTypeBuilder<StockMovement> builder)
    {
        EntityMapping.MapBase(builder, "StockMovements");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Delta).IsRequired();
        builder.Property(e => e.StockBefore).IsRequired();
        builder.Property(e => e.StockAfter).IsRequired();

        builder.Property(e => e.Source)
            .IsRequired()
            .HasConversion<string>()
            .HasMaxLength(24);

        builder.Property(e => e.Reason).HasMaxLength(512);
        builder.Property(e => e.CreatedAtUtc).IsRequired();

        builder.HasOne<Product>()
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);

        // The history page always reads one product, newest first, inside the tenant.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.CreatedAtUtc })
            .IsDescending(false, false, true);
    }
}
