using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Wishlist + back-in-stock mappings (v0.6.0 §1/§4, migration <c>AddV060WishlistBackInStockLowStock</c>).
/// </summary>
public sealed class CustomerFavoriteProductConfiguration : IEntityTypeConfiguration<CustomerFavoriteProduct>
{
    public void Configure(EntityTypeBuilder<CustomerFavoriteProduct> builder)
    {
        EntityMapping.MapBase(builder, "CustomerFavoriteProducts");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.UserId).IsRequired();
        builder.Property(e => e.ProductId).IsRequired();
        builder.Property(e => e.CreatedAtUtc).IsRequired();

        // One heart per (customer, product) per shop: the API's POST is idempotent through this index.
        builder.HasIndex(e => new { e.TenantId, e.UserId, e.ProductId })
            .IsUnique()
            .HasDatabaseName("UX_CustomerFavoriteProducts_Tenant_User_Product");

        // The wishlist list reads user-scoped newest-first; the tenant filter is always part of the predicate.
        builder.HasIndex(e => new { e.TenantId, e.UserId, e.CreatedAtUtc })
            .HasDatabaseName("IX_CustomerFavoriteProducts_Tenant_User_CreatedAtUtc");

        // A deleted product must not leave a dangling heart behind.
        builder.HasOne(e => e.Product)
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}

/// <summary>
/// User-level saved shops. No tenant query filter by design (see <see cref="CustomerFavoriteShop"/>), hence no
/// <c>MapTenant</c> and no FK to <c>Tenants</c>.
/// </summary>
public sealed class CustomerFavoriteShopConfiguration : IEntityTypeConfiguration<CustomerFavoriteShop>
{
    public void Configure(EntityTypeBuilder<CustomerFavoriteShop> builder)
    {
        EntityMapping.MapBase(builder, "CustomerFavoriteShops");

        builder.Property(e => e.UserId).IsRequired();
        builder.Property(e => e.TenantId).IsRequired();
        builder.Property(e => e.CreatedAtUtc).IsRequired();

        builder.HasIndex(e => new { e.UserId, e.TenantId })
            .IsUnique()
            .HasDatabaseName("UX_CustomerFavoriteShops_User_Tenant");

        builder.HasIndex(e => new { e.UserId, e.CreatedAtUtc })
            .HasDatabaseName("IX_CustomerFavoriteShops_User_CreatedAtUtc");
    }
}

public sealed class BackInStockSubscriptionConfiguration : IEntityTypeConfiguration<BackInStockSubscription>
{
    public void Configure(EntityTypeBuilder<BackInStockSubscription> builder)
    {
        EntityMapping.MapBase(builder, "BackInStockSubscriptions");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.ProductId).IsRequired();
        builder.Property(e => e.UserId).IsRequired();
        builder.Property(e => e.TelegramUserId).IsRequired();
        builder.Property(e => e.CreatedAtUtc).IsRequired();
        builder.Property(e => e.NotifiedAtUtc);

        // Partial unique index: a customer holds at most one *pending* subscription per (product, variant)
        // and may re-subscribe after being notified. Re-subscribing is therefore a plain unique violation →
        // idempotent 200. NULLS NOT DISTINCT (AreNullsDistinct(false)) makes two product-level waits
        // (VariantId null) conflict exactly like the pre-variant (TenantId, ProductId, UserId) index did.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.VariantId, e.UserId })
            .IsUnique()
            .AreNullsDistinct(false)
            .HasFilter("\"NotifiedAtUtc\" IS NULL")
            .HasDatabaseName("UX_BackInStockSubscriptions_Tenant_Product_Variant_User_Pending");

        // The 0 → >0 trigger reads pending waiters of one product; the merchant badge counts them per product.
        builder.HasIndex(e => new { e.TenantId, e.ProductId })
            .HasFilter("\"NotifiedAtUtc\" IS NULL")
            .HasDatabaseName("IX_BackInStockSubscriptions_Tenant_Product_Pending");

        builder.HasOne(e => e.Product)
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Cascade);

        // RESTRICT, never SET NULL: widening a variant wait to a product wait on variant delete would
        // silently notify the wrong customers (§2.7).
        builder.HasOne(e => e.Variant)
            .WithMany()
            .HasForeignKey(e => e.VariantId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}

public sealed class ProductLowStockAlertStateConfiguration : IEntityTypeConfiguration<Product>
{
    public void Configure(EntityTypeBuilder<Product> builder)
    {
        // Stored as int, default 0, with no backfill: every existing product starts in None.
        builder.Property(e => e.LowStockAlertState)
            .HasConversion<int>()
            .IsRequired()
            .HasDefaultValue(ProductLowStockAlertState.None);
    }
}
