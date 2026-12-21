using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Digital code pool mapping (v0.6.0 §2.7, migration <c>AddV060DigitalDelivery</c>). The partial free-claim index and
/// the unique <c>(TenantId, ProductId, CodeValue)</c> index are the two indexes the claim query and the bulk import
/// depend on; both are declared by name because the migration asserts them.
/// </summary>
public sealed class ProductDigitalCodeConfiguration : IEntityTypeConfiguration<ProductDigitalCode>
{
    public void Configure(EntityTypeBuilder<ProductDigitalCode> builder)
    {
        EntityMapping.MapBase(builder, "ProductDigitalCodes");

        builder.Property(e => e.TenantId).IsRequired();

        builder.Property(e => e.CodeValue).IsRequired().HasMaxLength(2000);

        builder.Property(e => e.VariantId);

        builder.Property(e => e.IsClaimed).IsRequired().HasDefaultValue(false);

        builder.Property(e => e.CreatedAtUtc).IsRequired();

        // The hot path: "give me the next N unclaimed codes of this product" ordered by creation.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.IsClaimed, e.CreatedAtUtc })
            .HasDatabaseName("IX_ProductDigitalCodes_FreeClaim");

        // Import dedupe is case-sensitive on the trimmed value, so the index must be too (no citext/upper()).
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.CodeValue })
            .IsUnique()
            .HasDatabaseName("UX_ProductDigitalCodes_TenantProductCode");

        builder.HasIndex(e => e.TenantId)
            .HasDatabaseName("IX_ProductDigitalCodes_TenantId");

        // v0.9.0 variant-scoped pools: per-tenant claim/import queries over one (product, variant) scope.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.VariantId, e.IsClaimed })
            .HasDatabaseName("IX_ProductDigitalCodes_Tenant_Product_Variant_Claimed");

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

        builder.HasOne<Order>()
            .WithMany()
            .HasForeignKey(e => e.ClaimedOrderId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<OrderItem>()
            .WithMany()
            .HasForeignKey(e => e.ClaimedOrderItemId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
