using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Digital delivery configuration mapping (v0.6.0 §2.6, migration <c>AddV060DigitalDelivery</c>). The row is keyed by
/// <c>ProductId</c> (shared primary key, 1:1 with <c>Products</c>), so a product has at most one configuration.
/// </summary>
public sealed class ProductDigitalConfigConfiguration : IEntityTypeConfiguration<ProductDigitalConfig>
{
    public void Configure(EntityTypeBuilder<ProductDigitalConfig> builder)
    {
        builder.ToTable(
            "ProductDigitalConfigs",
            table =>
            {
                table.HasCheckConstraint(
                    "CK_ProductDigitalConfigs_DeliveryType",
                    "\"DeliveryType\" IN (0, 1, 2, 3)");

                // A FileAsset config is only meaningful with a complete file triple; anything else is half-uploaded state.
                table.HasCheckConstraint(
                    "CK_ProductDigitalConfigs_FileAsset",
                    "\"DeliveryType\" <> 3 OR (\"FileStoragePath\" IS NOT NULL AND \"FileName\" IS NOT NULL AND \"FileSizeBytes\" IS NOT NULL)");
            });

        builder.HasKey(e => e.ProductId);
        builder.Property(e => e.ProductId).ValueGeneratedNever();

        builder.Property(e => e.TenantId).IsRequired();

        builder.Property(e => e.Enabled).IsRequired();

        builder.Property(e => e.DeliveryType)
            .IsRequired()
            .HasConversion<int>()
            .HasDefaultValue(DigitalDeliveryType.None);

        builder.Property(e => e.StaticContentText).HasMaxLength(4000);

        builder.Property(e => e.DeliveryNote).HasMaxLength(1000);

        builder.Property(e => e.SyncStockWithCodePool).IsRequired().HasDefaultValue(true);

        builder.Property(e => e.FileStoragePath).HasMaxLength(512);

        builder.Property(e => e.FileName).HasMaxLength(260);

        builder.Property(e => e.FileContentType).HasMaxLength(120);

        builder.Property(e => e.FileSizeBytes);

        builder.Property(e => e.CreatedAt).IsRequired();

        builder.Property(e => e.UpdatedAt).IsRequired();

        builder.HasIndex(e => e.TenantId)
            .HasDatabaseName("IX_ProductDigitalConfigs_TenantId");

        // Deleting a product takes its configuration with it; the tenant itself cannot be deleted while products exist.
        builder.HasOne(e => e.Product)
            .WithOne()
            .HasForeignKey<ProductDigitalConfig>(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
