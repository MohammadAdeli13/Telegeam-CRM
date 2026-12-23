using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Global unit of measure mapping (v0.10.0 contract §1.1). Non-tenant reference table: no
/// <c>TenantId</c>, so the tenant filter loop and the tenant guard skip it untouched.
/// </summary>
public sealed class GlobalUnitConfiguration : IEntityTypeConfiguration<GlobalUnit>
{
    public void Configure(EntityTypeBuilder<GlobalUnit> builder)
    {
        builder.ToTable("GlobalUnits");
        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.Code).IsRequired().HasColumnType("text");
        builder.Property(e => e.TitleFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.Symbol).IsRequired().HasColumnType("text");
        builder.Property(e => e.TaxOfficialCode).HasColumnType("text");

        builder.HasAlternateKey(e => e.Code).HasName("UX_GlobalUnits_Code");
    }
}

/// <summary>Global category tree mapping (v0.10.0 contract §1.1). Self-FK is <c>ON DELETE RESTRICT</c>.</summary>
public sealed class GlobalCategoryConfiguration : IEntityTypeConfiguration<GlobalCategory>
{
    public void Configure(EntityTypeBuilder<GlobalCategory> builder)
    {
        builder.ToTable("GlobalCategories", t => t.HasCheckConstraint(
            "CK_GlobalCategories_Depth",
            "\"Depth\" BETWEEN 1 AND 3"));

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.Slug).IsRequired().HasColumnType("text");
        builder.Property(e => e.TitleFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.PathFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.Depth).IsRequired();
        builder.Property(e => e.SortOrder).IsRequired();

        // v0.11.0 §1.2: dataset-supplied flag; exactly one row (other-products) is true.
        builder.Property(e => e.AllowCustomAttributes).IsRequired().HasDefaultValue(false);

        builder.HasAlternateKey(e => e.Slug).HasName("UX_GlobalCategories_Slug");

        builder.HasOne<GlobalCategory>()
            .WithMany()
            .HasForeignKey(e => e.ParentId)
            .HasConstraintName("FK_GlobalCategories_Parent")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(e => new { e.ParentId, e.SortOrder })
            .HasDatabaseName("IX_GlobalCategories_Parent_SortOrder");
        builder.HasIndex(e => e.Depth).HasDatabaseName("IX_GlobalCategories_Depth");
    }
}

/// <summary>Global category attribute mapping (v0.10.0 contract §1.1).</summary>
public sealed class GlobalCategoryAttributeConfiguration : IEntityTypeConfiguration<GlobalCategoryAttribute>
{
    public void Configure(EntityTypeBuilder<GlobalCategoryAttribute> builder)
    {
        builder.ToTable("GlobalCategoryAttributes", t =>
        {
            t.HasCheckConstraint(
                "CK_GlobalCategoryAttributes_DataType",
                "\"DataType\" IN ('select', 'number', 'boolean', 'text')");
            // v0.11.0 §1.2: custom values exist only for select attributes (dataset ground truth: 248 rows).
            t.HasCheckConstraint(
                "CK_GlobalCategoryAttributes_AllowCustom_SelectOnly",
                "\"AllowCustom\" = false OR \"DataType\" = 'select'");
        });

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.Code).IsRequired().HasColumnType("text");
        builder.Property(e => e.TitleFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.GroupFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.DataType).IsRequired().HasColumnType("text");
        builder.Property(e => e.UnitCode).HasColumnType("text");
        builder.Property(e => e.IsRequired).IsRequired();
        builder.Property(e => e.IsFilterable).IsRequired();
        builder.Property(e => e.IsComparable).IsRequired();
        builder.Property(e => e.IsVariant).IsRequired();
        builder.Property(e => e.IsSpecVeto).IsRequired();
        builder.Property(e => e.SortOrder).IsRequired();

        // v0.11.0 §1.2: select attributes may accept a merchant-authored custom value.
        builder.Property(e => e.AllowCustom).IsRequired().HasDefaultValue(false);

        builder.HasAlternateKey(e => new { e.CategoryId, e.Code })
            .HasName("UX_GlobalCategoryAttributes_Category_Code");

        builder.HasOne<GlobalCategory>()
            .WithMany()
            .HasForeignKey(e => e.CategoryId)
            .HasConstraintName("FK_GlobalCategoryAttributes_Category")
            .OnDelete(DeleteBehavior.Cascade);

        // Unit reference targets the alternate key GlobalUnits.Code, never the surrogate Id.
        builder.HasOne<GlobalUnit>()
            .WithMany()
            .HasForeignKey(e => e.UnitCode)
            .HasPrincipalKey(u => u.Code)
            .HasConstraintName("FK_GlobalCategoryAttributes_Unit")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(e => new { e.CategoryId, e.SortOrder })
            .HasDatabaseName("IX_GlobalCategoryAttributes_Category_SortOrder");
        builder.HasIndex(e => new { e.CategoryId, e.SortOrder })
            .HasFilter("\"IsVariant\" = true")
            .HasDatabaseName("IX_GlobalCategoryAttributes_Category_IsVariant");
    }
}

/// <summary>Global attribute option mapping (v0.10.0 contract §1.1).</summary>
public sealed class GlobalAttributeOptionConfiguration : IEntityTypeConfiguration<GlobalAttributeOption>
{
    public void Configure(EntityTypeBuilder<GlobalAttributeOption> builder)
    {
        builder.ToTable("GlobalAttributeOptions");

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.Code).IsRequired().HasColumnType("text");
        builder.Property(e => e.LabelFa).IsRequired().HasColumnType("text");
        builder.Property(e => e.SortOrder).IsRequired();

        builder.HasAlternateKey(e => new { e.AttributeId, e.Code })
            .HasName("UX_GlobalAttributeOptions_Attribute_Code");

        builder.HasOne<GlobalCategoryAttribute>()
            .WithMany()
            .HasForeignKey(e => e.AttributeId)
            .HasConstraintName("FK_GlobalAttributeOptions_Attribute")
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(e => new { e.AttributeId, e.SortOrder })
            .HasDatabaseName("IX_GlobalAttributeOptions_Attribute_SortOrder");
    }
}

/// <summary>Applied-dataset proof row mapping (v0.10.0 contract §1.1).</summary>
public sealed class GlobalTaxonomySeedConfiguration : IEntityTypeConfiguration<GlobalTaxonomySeed>
{
    public void Configure(EntityTypeBuilder<GlobalTaxonomySeed> builder)
    {
        builder.ToTable("GlobalTaxonomySeeds");
        builder.HasKey(e => e.DatasetVersion);

        builder.Property(e => e.DatasetVersion).IsRequired().HasColumnType("text");
        builder.Property(e => e.TaxonomyChecksum).IsRequired().HasColumnType("text");
        builder.Property(e => e.UnitsChecksum).IsRequired().HasColumnType("text");
        builder.Property(e => e.AppliedAtUtc)
            .IsRequired()
            .HasColumnType("timestamp with time zone")
            .HasDefaultValueSql("now()");
        builder.Property(e => e.MetaCounts).IsRequired().HasColumnType("jsonb");
    }
}

/// <summary>
/// The v0.10.0 portion of the <see cref="Product"/> mapping (contract §3.1): optional leaf link, its
/// RESTRICT foreign key and the reverse-lookup index. Coexists with <c>ProductConfiguration</c>.
/// </summary>
public sealed class ProductGlobalTaxonomyConfiguration : IEntityTypeConfiguration<Product>
{
    public void Configure(EntityTypeBuilder<Product> builder)
    {
        // v0.11.0 §1.2: the leaf link is REQUIRED at the DB level after the guarded M1.5 pipeline step.
        // The EF model keeps it nullable: the migration is additive (no SET NOT NULL), the backfill
        // pipeline owns the constraint, and test fixtures that predate the v5.0.2 seed can still
        // insert products. Every application write path resolves a leaf (create defaults to
        // other-products), so no request handler ever writes NULL.
        builder.Property(e => e.GlobalCategoryId).HasColumnType("uuid");

        builder.HasOne(e => e.GlobalCategory)
            .WithMany()
            .HasForeignKey(e => e.GlobalCategoryId)
            .HasConstraintName("FK_Products_GlobalCategory")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(e => e.GlobalCategoryId).HasDatabaseName("IX_Products_GlobalCategoryId");
    }
}

/// <summary>
/// Typed structured attribute value mapping (v0.10.0 contract §3.2). Tenant-owned, parallel to the
/// custom <c>SpecificationsJson</c> store; the CHECK constraints keep exactly one value column populated.
/// </summary>
public sealed class ProductAttributeValueConfiguration : IEntityTypeConfiguration<ProductAttributeValue>
{
    public void Configure(EntityTypeBuilder<ProductAttributeValue> builder)
    {
        builder.ToTable("ProductAttributeValues", t =>
        {
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_DataType",
                "\"DataType\" IN ('select', 'number', 'boolean', 'text')");
            // v0.11.0 §1.4: a select row holds either a predefined OptionCode or merchant custom text
            // in TextValue — never both, never neither.
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_Shape_Select",
                "\"DataType\" <> 'select' OR ((\"OptionCode\" IS NOT NULL AND \"TextValue\" IS NULL " +
                "AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL) OR (\"OptionCode\" IS NULL " +
                "AND \"TextValue\" IS NOT NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL))");
            // v0.11.0 §1.4: DB-level guard for the 200-character custom-value cap.
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_SelectTextLength",
                "\"DataType\" <> 'select' OR \"TextValue\" IS NULL OR char_length(\"TextValue\") <= 200");
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_Shape_Number",
                "\"DataType\" <> 'number' OR (\"NumberValue\" IS NOT NULL AND \"TextValue\" IS NULL " +
                "AND \"OptionCode\" IS NULL AND \"BooleanValue\" IS NULL)");
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_Shape_Boolean",
                "\"DataType\" <> 'boolean' OR (\"BooleanValue\" IS NOT NULL AND \"TextValue\" IS NULL " +
                "AND \"NumberValue\" IS NULL AND \"OptionCode\" IS NULL)");
            t.HasCheckConstraint(
                "CK_ProductAttributeValues_Shape_Text",
                "\"DataType\" <> 'text' OR (\"TextValue\" IS NOT NULL AND \"OptionCode\" IS NULL " +
                "AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL)");
        });

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        // The contract §3.2 DDL defines exactly nine columns — no CreatedAt/UpdatedAt audit pair.
        builder.Ignore(e => e.CreatedAt);
        builder.Ignore(e => e.UpdatedAt);

        builder.Property(e => e.TenantId).IsRequired();
        builder.Property(e => e.ProductId).IsRequired();
        builder.Property(e => e.AttributeId).IsRequired();
        builder.Property(e => e.DataType).IsRequired().HasColumnType("text");
        builder.Property(e => e.TextValue).HasColumnType("text");
        builder.Property(e => e.NumberValue).HasPrecision(18, 4);
        builder.Property(e => e.BooleanValue);
        builder.Property(e => e.OptionCode).HasColumnType("text");

        builder.HasAlternateKey(e => new { e.ProductId, e.AttributeId })
            .HasName("UX_ProductAttributeValues_Product_Attribute");

        builder.HasOne<Product>()
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .HasConstraintName("FK_ProductAttributeValues_Product")
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<GlobalCategoryAttribute>()
            .WithMany()
            .HasForeignKey(e => e.AttributeId)
            .HasConstraintName("FK_ProductAttributeValues_Attribute")
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(e => new { e.AttributeId, e.OptionCode })
            .HasDatabaseName("IX_ProductAttributeValues_Attribute_OptionCode");
    }
}
