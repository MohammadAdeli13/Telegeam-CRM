using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence;

/// <summary>
/// The single EF Core context. Tenant isolation is enforced twice: a global query filter
/// on every <see cref="ITenantOwned"/> entity, and the <see cref="TenantGuardInterceptor"/>.
/// Every write is also folded into UTC by <see cref="UtcNormalization"/> before it is bound, so a
/// non-zero-offset timestamp can never reach a <c>timestamp with time zone</c> column (BE-3's coupon 500).
/// </summary>
public class CrmDbContext : DbContext, IAppDbContext
{
    private readonly ITenantContext _tenantContext;

    public CrmDbContext(DbContextOptions<CrmDbContext> options, ITenantContext tenantContext)
        : base(options)
    {
        _tenantContext = tenantContext;
    }

    /// <inheritdoc />
    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        UtcNormalization.NormalizeToUtc(this);
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    /// <inheritdoc />
    public override Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess,
        CancellationToken cancellationToken = default)
    {
        UtcNormalization.NormalizeToUtc(this);
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    public DbSet<Tenant> Tenants => Set<Tenant>();

    public DbSet<User> Users => Set<User>();

    public DbSet<TenantMember> TenantMembers => Set<TenantMember>();

    /// <summary>Single-use staff invitations (v0.8.0-contract §3.2).</summary>
    public DbSet<TenantInvitation> TenantInvitations => Set<TenantInvitation>();

    public DbSet<Category> Categories => Set<Category>();

    public DbSet<Product> Products => Set<Product>();

    public DbSet<ProductImage> ProductImages => Set<ProductImage>();

    public DbSet<ProductVariant> ProductVariants => Set<ProductVariant>();

    public DbSet<ProductVariantOption> ProductVariantOptions => Set<ProductVariantOption>();

    public DbSet<Customer> Customers => Set<Customer>();

    public DbSet<CustomerAddress> CustomerAddresses => Set<CustomerAddress>();

    public DbSet<ShippingMethod> ShippingMethods => Set<ShippingMethod>();

    public DbSet<Tag> Tags => Set<Tag>();

    public DbSet<CustomerTag> CustomerTags => Set<CustomerTag>();

    public DbSet<Order> Orders => Set<Order>();

    public DbSet<Coupon> Coupons => Set<Coupon>();

    public DbSet<OrderItem> OrderItems => Set<OrderItem>();

    public DbSet<OrderStatusHistory> OrderStatusHistories => Set<OrderStatusHistory>();

    public DbSet<OutboxMessage> OutboxMessages => Set<OutboxMessage>();

    public DbSet<ShopSetting> ShopSettings => Set<ShopSetting>();

    public DbSet<StockMovement> StockMovements => Set<StockMovement>();

    /// <summary>Persistent idempotency reservations (v0.4.0-contract §2.2).</summary>
    public DbSet<IdempotencyRecord> IdempotencyRecords => Set<IdempotencyRecord>();

    /// <summary>Linked Telegram channels, one per shop (v0.4.0-contract §4.1).</summary>
    public DbSet<ChannelLink> ChannelLinks => Set<ChannelLink>();

    /// <summary>Channel ingestion windows (v0.4.0-contract §4.1).</summary>
    public DbSet<IngestionSession> IngestionSessions => Set<IngestionSession>();

    /// <summary>Drafts collected from the linked channel (v0.4.0-contract §4.1).</summary>
    public DbSet<ProductDraft> ProductDrafts => Set<ProductDraft>();

    /// <summary>Product-to-channel post mapping (v0.4.0-contract §5.1).</summary>
    public DbSet<ChannelPost> ChannelPosts => Set<ChannelPost>();

    /// <summary>Buyer wishlist of products (v0.6.0 §1).</summary>
    public DbSet<CustomerFavoriteProduct> CustomerFavoriteProducts => Set<CustomerFavoriteProduct>();

    /// <summary>Buyer wishlist of shops (v0.6.0 §1). User-level, deliberately not tenant-owned.</summary>
    public DbSet<CustomerFavoriteShop> CustomerFavoriteShops => Set<CustomerFavoriteShop>();

    /// <summary>Pending «notify me when back in stock» waiters (v0.6.0 §4).</summary>
    public DbSet<BackInStockSubscription> BackInStockSubscriptions => Set<BackInStockSubscription>();

    public DbSet<ProductDigitalConfig> ProductDigitalConfigs => Set<ProductDigitalConfig>();

    public DbSet<ProductDigitalCode> ProductDigitalCodes => Set<ProductDigitalCode>();

    public DbSet<OrderDigitalDelivery> OrderDigitalDeliveries => Set<OrderDigitalDelivery>();

    /// <summary>Merchant broadcast campaigns (v0.6.0-contract §2.9).</summary>
    public DbSet<MerchantCampaign> MerchantCampaigns => Set<MerchantCampaign>();

    /// <summary>Frozen per-campaign audience rows (v0.6.0-contract §2.10).</summary>
    public DbSet<MerchantCampaignRecipient> MerchantCampaignRecipients => Set<MerchantCampaignRecipient>();

    /// <summary>Global units of measure; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    public DbSet<GlobalUnit> GlobalUnits => Set<GlobalUnit>();

    /// <summary>Global product category tree; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    public DbSet<GlobalCategory> GlobalCategories => Set<GlobalCategory>();

    /// <summary>Global leaf attributes; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    public DbSet<GlobalCategoryAttribute> GlobalCategoryAttributes => Set<GlobalCategoryAttribute>();

    /// <summary>Global attribute options; non-tenant reference data (v0.10.0 contract §1.1).</summary>
    public DbSet<GlobalAttributeOption> GlobalAttributeOptions => Set<GlobalAttributeOption>();

    /// <summary>Applied global taxonomy dataset proof row (v0.10.0 contract §1.1).</summary>
    public DbSet<GlobalTaxonomySeed> GlobalTaxonomySeeds => Set<GlobalTaxonomySeed>();

    /// <summary>Typed structured attribute values of tenant products (v0.10.0 contract §3.2).</summary>
    public DbSet<ProductAttributeValue> ProductAttributeValues => Set<ProductAttributeValue>();

    /// <summary>Merchant-authored free-form specification rows (v0.11.0 contract §3.3).</summary>
    public DbSet<ProductCustomSpecification> ProductCustomSpecifications => Set<ProductCustomSpecification>();


    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(CrmDbContext).Assembly);
        ApplyTenantQueryFilters(modelBuilder);
    }

    /// <summary>
    /// Applies <c>e =&gt; e.TenantId == _tenantContext.TenantId</c> to every tenant-owned
    /// entity. When no tenant is resolved the filter compares against
    /// <see cref="Guid.Empty"/>, which matches nothing — a tenant-scoped query can never
    /// leak another tenant's rows, it simply returns none.
    /// </summary>
    private void ApplyTenantQueryFilters(ModelBuilder modelBuilder)
    {
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            if (!typeof(ITenantOwned).IsAssignableFrom(entityType.ClrType))
            {
                continue;
            }

            var method = typeof(CrmDbContext)
                .GetMethod(nameof(SetTenantFilter), System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
                .MakeGenericMethod(entityType.ClrType);

            method.Invoke(this, [modelBuilder]);
        }
    }

    private void SetTenantFilter<TEntity>(ModelBuilder modelBuilder)
        where TEntity : class, ITenantOwned
    {
        modelBuilder.Entity<TEntity>().HasQueryFilter(e => e.TenantId == _tenantContext.TenantId);
    }
}
