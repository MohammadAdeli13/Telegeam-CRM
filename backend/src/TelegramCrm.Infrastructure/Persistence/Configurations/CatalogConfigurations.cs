using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

public sealed class CategoryConfiguration : IEntityTypeConfiguration<Category>
{
    public void Configure(EntityTypeBuilder<Category> builder)
    {
        EntityMapping.MapBase(builder, "Categories");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Name).IsRequired().HasMaxLength(120);
        builder.Property(e => e.NameEn).HasMaxLength(120);
        builder.Property(e => e.Slug).IsRequired().HasMaxLength(40);
        builder.Property(e => e.SortOrder).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.IsActive).IsRequired();

        builder.Property(e => e.SpecificationTemplateJson)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue("[]");
        builder.ToTable(t => t.HasCheckConstraint(
            "CK_Categories_SpecificationTemplate",
            "CASE WHEN jsonb_typeof(\"SpecificationTemplateJson\") = 'array' THEN jsonb_array_length(\"SpecificationTemplateJson\") <= 30 ELSE false END"));

        builder.HasIndex(e => new { e.TenantId, e.Slug }).IsUnique();

        // Self-referencing tree: RESTRICT keeps a category with children from vanishing silently —
        // the service turns that into 409 category_has_children.
        builder.HasIndex(e => new { e.TenantId, e.ParentCategoryId });

        builder.HasOne(e => e.ParentCategory)
            .WithMany(c => c.Children)
            .HasForeignKey(e => e.ParentCategoryId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class ProductConfiguration : IEntityTypeConfiguration<Product>
{
    public void Configure(EntityTypeBuilder<Product> builder)
    {
        EntityMapping.MapBase(builder, "Products");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Name).IsRequired().HasMaxLength(200);
        builder.Property(e => e.NameEn).HasMaxLength(200);
        builder.Property(e => e.Description).HasMaxLength(4000);
        builder.Property(e => e.Price).HasPrecision(18, 2).IsRequired();
        builder.Property(e => e.CompareAtPrice).HasPrecision(18, 2);
        builder.Property(e => e.DiscountBasePrice).HasPrecision(18, 2);
        builder.Property(e => e.CostPrice).HasPrecision(18, 2);
        builder.Property(e => e.Sku).HasMaxLength(64);
        builder.Property(e => e.SpecificationsJson)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue("[]");
        builder.Property(e => e.Stock).IsRequired();
        builder.Property(e => e.IsActive).IsRequired();

        // Channel-visible content revision (v0.4.0-contract §5.1): additive column, defaults to 0.
        builder.Property(e => e.ChannelRevision).IsRequired().HasDefaultValue(0L);

        // PostgreSQL system column used as the concurrency token (contract v1.2 §3.7).
        builder.Property(e => e.RowVersion).IsRowVersion();

        builder.HasIndex(e => new { e.TenantId, e.IsActive });

        // A SKU is unique inside one shop; products without a SKU are unaffected by the constraint.
        builder.HasIndex(e => new { e.TenantId, e.Sku })
            .IsUnique()
            .HasFilter("\"Sku\" IS NOT NULL")
            .HasDatabaseName("UX_Products_Sku");

        builder.HasOne(e => e.Category)
            .WithMany(c => c.Products)
            .HasForeignKey(e => e.CategoryId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.ToTable(t =>
        {
            t.HasCheckConstraint("CK_Products_Price", "\"Price\" >= 0");
            t.HasCheckConstraint(
                "CK_Products_CompareAtPrice",
                "\"CompareAtPrice\" IS NULL OR \"CompareAtPrice\" > \"Price\"");
            t.HasCheckConstraint("CK_Products_CostPrice", "\"CostPrice\" IS NULL OR \"CostPrice\" >= 0");
            t.HasCheckConstraint("CK_Products_Stock", "\"Stock\" >= 0");
        });
    }
}

public sealed class ProductImageConfiguration : IEntityTypeConfiguration<ProductImage>
{
    public void Configure(EntityTypeBuilder<ProductImage> builder)
    {
        EntityMapping.MapBase(builder, "ProductImages");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.StoragePath).IsRequired().HasMaxLength(512);
        builder.Property(e => e.AltText).HasMaxLength(300);
        builder.Property(e => e.SortOrder).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.IsPrimary).IsRequired();

        builder.HasIndex(e => new { e.ProductId, e.SortOrder });

        // At most one primary image per product.
        builder.HasIndex(e => e.ProductId)
            .IsUnique()
            .HasFilter("\"IsPrimary\"")
            .HasDatabaseName("UX_ProductImages_Primary");

        builder.HasOne(e => e.Product)
            .WithMany(p => p.Images)
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}

public sealed class ProductVariantConfiguration : IEntityTypeConfiguration<ProductVariant>
{
    public void Configure(EntityTypeBuilder<ProductVariant> builder)
    {
        EntityMapping.MapBase(builder, "ProductVariants");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Label).IsRequired().HasMaxLength(120);
        builder.Property(e => e.Price).HasPrecision(18, 2);
        builder.Property(e => e.CompareAtPrice).HasPrecision(18, 2);
        builder.Property(e => e.DiscountBasePrice).HasPrecision(18, 2);
        builder.Property(e => e.CostPrice).HasPrecision(18, 2);
        builder.Property(e => e.Sku).HasMaxLength(64);
        builder.Property(e => e.Stock).IsRequired();
        builder.Property(e => e.IsActive).IsRequired();
        builder.Property(e => e.SortOrder).IsRequired().HasDefaultValue(0);

        // Per-variant low-stock alert state (§2.2); the zero default means the migration backfills nothing.
        builder.Property(e => e.LowStockAlertState)
            .HasConversion<int>()
            .IsRequired()
            .HasDefaultValue(ProductLowStockAlertState.None);

        // PostgreSQL system column used as the concurrency token (mirror of Products.RowVersion).
        builder.Property(e => e.RowVersion).IsRowVersion();

        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.SortOrder })
            .HasDatabaseName("IX_ProductVariants_Tenant_Product_SortOrder");
        builder.HasIndex(e => new { e.TenantId, e.IsActive })
            .HasDatabaseName("IX_ProductVariants_Tenant_IsActive");
        builder.HasIndex(e => new { e.ProductId, e.IsActive, e.Price })
            .HasDatabaseName("IX_ProductVariants_Product_IsActive_Price");

        // A variant SKU is unique inside one shop; variants without a SKU are unaffected. The service
        // ALSO collision-checks against Products.Sku in both directions (409 sku_taken, §1.3) — this
        // index only covers variant-vs-variant.
        builder.HasIndex(e => new { e.TenantId, e.Sku })
            .IsUnique()
            .HasFilter("\"Sku\" IS NOT NULL")
            .HasDatabaseName("UX_ProductVariants_Sku");

        // Cascade: a variant is deleted through the service-guarded path only (never-ordered variants);
        // ordered ones are RESTRICT-protected by OrderItems/StockMovements above the aggregate.
        builder.HasOne(e => e.Product)
            .WithMany(p => p.Variants)
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);

        // Deleting the image unlinks the variant; it never takes the variant with it.
        builder.HasOne(e => e.Image)
            .WithMany()
            .HasForeignKey(e => e.ImageId)
            .OnDelete(DeleteBehavior.SetNull);

        builder.ToTable(t =>
        {
            t.HasCheckConstraint("CK_ProductVariants_Price", "\"Price\" >= 0");
            t.HasCheckConstraint(
                "CK_ProductVariants_CompareAtPrice",
                "\"Price\" IS NULL OR \"CompareAtPrice\" IS NULL OR \"CompareAtPrice\" > \"Price\"");
            t.HasCheckConstraint("CK_ProductVariants_CostPrice", "\"CostPrice\" IS NULL OR \"CostPrice\" >= 0");
            t.HasCheckConstraint("CK_ProductVariants_Stock", "\"Stock\" >= 0");
        });
    }
}

public sealed class ProductVariantOptionConfiguration : IEntityTypeConfiguration<ProductVariantOption>
{
    public void Configure(EntityTypeBuilder<ProductVariantOption> builder)
    {
        EntityMapping.MapBase(builder, "ProductVariantOptions");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Name).IsRequired().HasMaxLength(120);
        builder.Property(e => e.Value).IsRequired().HasMaxLength(200);
        builder.Property(e => e.AttributeCode).HasMaxLength(64);
        builder.Property(e => e.OptionValueCode).HasMaxLength(64);
        builder.Property(e => e.UnitCode).HasMaxLength(32);
        builder.Property(e => e.SortOrder).IsRequired().HasDefaultValue(0);

        builder.HasIndex(e => new { e.ProductVariantId, e.SortOrder })
            .HasDatabaseName("IX_ProductVariantOptions_Variant_SortOrder");
        builder.HasIndex(e => new { e.TenantId, e.AttributeCode, e.OptionValueCode })
            .HasDatabaseName("IX_ProductVariantOptions_Tenant_Codes");

        // At most one row per taxonomy attribute code on a variant, when the code is present (23505 →
        // 409 attribute_code_taken in the service). Free-form rows (null code) are unaffected.
        builder.HasIndex(e => new { e.ProductVariantId, e.AttributeCode })
            .IsUnique()
            .HasFilter("\"AttributeCode\" IS NOT NULL")
            .HasDatabaseName("UX_ProductVariantOptions_Variant_AttributeCode");

        builder.HasOne(e => e.ProductVariant)
            .WithMany(v => v.Options)
            .HasForeignKey(e => e.ProductVariantId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
