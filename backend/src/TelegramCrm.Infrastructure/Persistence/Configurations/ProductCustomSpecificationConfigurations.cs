using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Merchant-authored free-form specification rows for products on a category with
/// <c>AllowCustomAttributes</c> (v0.11.0 contract §3.3). Tenant-owned: the global query filter and
/// the tenant guard apply through <see cref="TelegramCrm.Domain.Common.ITenantOwned"/>.
/// </summary>
/// <remarks>
/// <c>UX_ProductCustomSpecifications_ProductId_Title</c> is an expression index on
/// <c>lower("Title")</c>, which EF cannot model; it is created by the M1 migration only.
/// </remarks>
public sealed class ProductCustomSpecificationConfiguration
    : IEntityTypeConfiguration<ProductCustomSpecification>
{
    public void Configure(EntityTypeBuilder<ProductCustomSpecification> builder)
    {
        builder.ToTable("ProductCustomSpecifications", t =>
        {
            t.HasCheckConstraint(
                "CK_ProductCustomSpecifications_Position",
                "\"Position\" >= 0 AND \"Position\" < 20");
            t.HasCheckConstraint(
                "CK_ProductCustomSpecifications_Title",
                "char_length(btrim(\"Title\")) BETWEEN 1 AND 80");
            t.HasCheckConstraint(
                "CK_ProductCustomSpecifications_Value",
                "char_length(\"Value\") <= 500");
        });

        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();

        builder.Property(e => e.TenantId).IsRequired();
        builder.Property(e => e.ProductId).IsRequired();
        builder.Property(e => e.Title).IsRequired().HasMaxLength(80);
        builder.Property(e => e.Value).IsRequired().HasMaxLength(500);
        builder.Property(e => e.Position).IsRequired();

        builder.Property(e => e.CreatedAt)
            .IsRequired()
            .HasColumnType("timestamp with time zone")
            .HasDefaultValueSql("now()");
        builder.Property(e => e.UpdatedAt)
            .IsRequired()
            .HasColumnType("timestamp with time zone")
            .HasDefaultValueSql("now()");

        builder.HasOne<Product>()
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .HasConstraintName("FK_ProductCustomSpecifications_Products_ProductId")
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .HasConstraintName("FK_ProductCustomSpecifications_Tenants_TenantId")
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.Position })
            .HasDatabaseName("IX_ProductCustomSpecifications_TenantId_ProductId_Position");
    }
}
