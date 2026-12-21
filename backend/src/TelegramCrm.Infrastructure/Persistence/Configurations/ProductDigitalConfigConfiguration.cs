using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Digital delivery configuration mapping (v0.6.0 §2.6, variant scoping v0.9.0). The row owns its surrogate key;
/// <c>ProductId</c> is a required FK and <c>VariantId</c> is NULL for a product-level configuration or set for a
/// variant-level one. <c>UX_ProductDigitalConfigs_Tenant_Product_Variant</c> (NULLS NOT DISTINCT) is the
/// at-most-one-per-scope guarantee that the 1:1 shared key used to provide.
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

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.TenantId).IsRequired();

        builder.Property(e => e.ProductId).IsRequired();

        builder.Property(e => e.VariantId);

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

        // At most one configuration per scope: product-level rows (VariantId NULL) are NULLS NOT DISTINCT, so two
        // of them conflict exactly like the pre-variant shared-PK rows did. Same pattern as WishlistConfigurations.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.VariantId })
            .IsUnique()
            .AreNullsDistinct(false)
            .HasDatabaseName("UX_ProductDigitalConfigs_Tenant_Product_Variant");

        // Deleting a product takes its configurations with it; the tenant itself cannot be deleted while products exist.
        // WithMany (not WithOne): a product now has one row per scope, so ProductId must not carry a unique index.
        builder.HasOne(e => e.Product)
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne(e => e.Variant)
            .WithMany()
            .HasForeignKey(e => e.VariantId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
