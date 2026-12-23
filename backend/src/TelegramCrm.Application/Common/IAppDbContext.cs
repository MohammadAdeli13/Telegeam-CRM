using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Infrastructure;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Common;

/// <summary>
/// The persistence surface the application layer is allowed to use. It exposes the
/// EF Core <see cref="DbSet{TEntity}"/>s directly — there is deliberately no generic
/// repository wrapper (contract v1.2 §1.1). Implemented by the infrastructure DbContext.
/// </summary>
public interface IAppDbContext
{
    DbSet<Tenant> Tenants { get; }

    DbSet<User> Users { get; }

    DbSet<TenantMember> TenantMembers { get; }

    /// <summary>Single-use staff invitations (v0.8.0-contract §3.2).</summary>
    DbSet<TenantInvitation> TenantInvitations { get; }

    DbSet<Category> Categories { get; }

    DbSet<Product> Products { get; }

    DbSet<ProductImage> ProductImages { get; }

    DbSet<ProductVariant> ProductVariants { get; }

    DbSet<ProductVariantOption> ProductVariantOptions { get; }

    DbSet<Customer> Customers { get; }

    DbSet<CustomerAddress> CustomerAddresses { get; }

    DbSet<ShippingMethod> ShippingMethods { get; }

    DbSet<Tag> Tags { get; }

    DbSet<CustomerTag> CustomerTags { get; }

    DbSet<Order> Orders { get; }

    DbSet<Coupon> Coupons { get; }

    DbSet<OrderItem> OrderItems { get; }

    DbSet<OrderStatusHistory> OrderStatusHistories { get; }

    DbSet<OutboxMessage> OutboxMessages { get; }

    DbSet<ShopSetting> ShopSettings { get; }

    DbSet<StockMovement> StockMovements { get; }

    /// <summary>Persistent idempotency reservations (v0.4.0-contract §2.2).</summary>
    DbSet<IdempotencyRecord> IdempotencyRecords { get; }

    /// <summary>Linked Telegram channels, one per shop (v0.4.0-contract §4.1).</summary>
    DbSet<ChannelLink> ChannelLinks { get; }

    /// <summary>Channel ingestion windows (v0.4.0-contract §4.1).</summary>
    DbSet<IngestionSession> IngestionSessions { get; }

    /// <summary>Drafts collected from the linked channel (v0.4.0-contract §4.1).</summary>
    DbSet<ProductDraft> ProductDrafts { get; }

    /// <summary>Product-to-channel post mapping (v0.4.0-contract §5.1).</summary>
    DbSet<ChannelPost> ChannelPosts { get; }

    /// <summary>Buyer wishlist of products (v0.6.0 §1).</summary>
    DbSet<CustomerFavoriteProduct> CustomerFavoriteProducts { get; }

    /// <summary>Buyer wishlist of shops (v0.6.0 §1). User-level, deliberately not tenant-owned.</summary>
    DbSet<CustomerFavoriteShop> CustomerFavoriteShops { get; }

    /// <summary>Pending «notify me when back in stock» waiters (v0.6.0 §4).</summary>
    DbSet<BackInStockSubscription> BackInStockSubscriptions { get; }

    DbSet<ProductDigitalConfig> ProductDigitalConfigs { get; }

    DbSet<ProductDigitalCode> ProductDigitalCodes { get; }

    DbSet<OrderDigitalDelivery> OrderDigitalDeliveries { get; }

    /// <summary>Merchant broadcast campaigns (v0.6.0-contract §2.9).</summary>
    DbSet<MerchantCampaign> MerchantCampaigns { get; }

    /// <summary>Frozen per-campaign audience rows (v0.6.0-contract §2.10).</summary>
    DbSet<MerchantCampaignRecipient> MerchantCampaignRecipients { get; }

    /// <summary>Global units of measure; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    DbSet<GlobalUnit> GlobalUnits { get; }

    /// <summary>Global product category tree; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    DbSet<GlobalCategory> GlobalCategories { get; }

    /// <summary>Global leaf attributes; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    DbSet<GlobalCategoryAttribute> GlobalCategoryAttributes { get; }

    /// <summary>Global attribute options; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    DbSet<GlobalAttributeOption> GlobalAttributeOptions { get; }

    /// <summary>Applied global taxonomy dataset proof row (v0.10.0 contract §1.1).</summary>
    DbSet<GlobalTaxonomySeed> GlobalTaxonomySeeds { get; }

    /// <summary>Typed structured attribute values of tenant products (v0.10.0 contract §3.2).</summary>
    DbSet<ProductAttributeValue> ProductAttributeValues { get; }

    /// <summary>Merchant-authored free-form specification rows of tenant products (v0.11.0 contract §3.3).</summary>
    DbSet<ProductCustomSpecification> ProductCustomSpecifications { get; }

    /// <summary>
    /// Relational database facade, used for explicit transactions and set-based atomic
    /// updates (stock decrement / restore, contract v1.2 §3.3–§3.4).
    /// </summary>
    DatabaseFacade Database { get; }

    /// <summary>
    /// Change tracker of the underlying context. Needed to discard a unit of work that was rolled back, so its
    /// pending entities cannot be written by a later <see cref="SaveChangesAsync"/>.
    /// </summary>
    ChangeTracker ChangeTracker { get; }

    Task<int> SaveChangesAsync(CancellationToken cancellationToken = default);
}
