using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Merchant;

// ---------------------------------------------------------------------------
// Shop profile, branding, checkout & payment settings
// ---------------------------------------------------------------------------

/// <summary>Active shop profile, branding, and checkout settings returned by <c>/merchant/shop</c>.</summary>
public sealed record MerchantShopDto(
    Guid Id,
    string Slug,
    string Name,
    string DefaultLanguage,
    string Currency,
    bool IsActive,
    string? LogoUrl,
    string? DefaultProductImageUrl,
    bool RequireOrderApproval,
    bool ShowStockCount,
    int LowStockThreshold,
    int PaymentExpiryMinutes,
    bool EnableCardToCard,
    bool EnablePayOnDelivery,
    string? CardNumber,
    string? CardHolderName,
    string? BankName,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string? MiniAppUrl);

/// <summary>Request body of <c>PATCH /merchant/shop</c> — every field optional.</summary>
public sealed record UpdateMerchantShopRequest(
    string? Name = null,
    string? DefaultLanguage = null,
    string? Currency = null,
    bool? RequireOrderApproval = null,
    bool? ShowStockCount = null,
    int? PaymentExpiryMinutes = null,
    bool? EnableCardToCard = null,
    bool? EnablePayOnDelivery = null,
    string? CardNumber = null,
    string? CardHolderName = null,
    string? BankName = null,
    int? LowStockThreshold = null);


// ---------------------------------------------------------------------------
// Shipping methods
// ---------------------------------------------------------------------------

/// <summary>A delivery method configured by the merchant.</summary>
public sealed record ShippingMethodDto(
    Guid Id,
    string Name,
    string? Description,
    decimal Price,
    decimal? FreeAboveAmount,
    bool IsPayAtDestination,
    bool RequiresAddress,
    string? EstimatedDaysText,
    int SortOrder,
    bool IsActive,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

/// <summary>Request body of <c>POST /merchant/shipping-methods</c>.</summary>
public sealed record CreateShippingMethodRequest(
    string Name,
    string? Description,
    decimal Price,
    decimal? FreeAboveAmount,
    bool? IsPayAtDestination,
    bool? RequiresAddress,
    string? EstimatedDaysText,
    int? SortOrder,
    bool? IsActive);

/// <summary>Request body of <c>PATCH /merchant/shipping-methods/{id}</c> — every field optional.</summary>
public sealed record UpdateShippingMethodRequest(
    string? Name = null,
    string? Description = null,
    decimal? Price = null,
    decimal? FreeAboveAmount = null,
    bool? ClearFreeAboveAmount = null,
    bool? IsPayAtDestination = null,
    bool? RequiresAddress = null,
    string? EstimatedDaysText = null,
    int? SortOrder = null,
    bool? IsActive = null);

// ---------------------------------------------------------------------------
// Categories — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>A category as returned by the merchant back-office.</summary>
public sealed record CategoryDto(
    Guid Id,
    string Name,
    string? NameEn,
    string Slug,
    int SortOrder,
    bool IsActive,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    Guid? ParentCategoryId,
    IReadOnlyList<string> SpecificationTemplate);

/// <summary>Request body of <c>POST /merchant/categories</c>.</summary>
/// <remarks>
/// <c>ParentCategoryId</c> must be a category of the same shop; a missing (or another shop's)
/// parent is <c>404 category_not_found</c>, a self-reference <c>409 category_parent_invalid</c>,
/// a descendant <c>409 category_cycle_detected</c>, and a fourth level
/// <c>409 category_depth_exceeded</c>.
/// </remarks>
public sealed record CreateCategoryRequest(
    string Name,
    string? NameEn,
    string Slug,
    int? SortOrder,
    bool? IsActive,
    Guid? ParentCategoryId = null,
    IReadOnlyList<string>? SpecificationTemplate = null);

/// <summary>Request body of <c>PATCH /merchant/categories/{id}</c> — every field optional.</summary>
/// <remarks>
/// Because a nullable field cannot distinguish "absent" from an explicit JSON <c>null</c>, moving a
/// category back to the root is expressed with <c>ClearParentCategory: true</c>.
/// </remarks>
public sealed record UpdateCategoryRequest(
    string? Name,
    string? NameEn,
    string? Slug,
    int? SortOrder,
    bool? IsActive,
    Guid? ParentCategoryId = null,
    bool? ClearParentCategory = null,
    IReadOnlyList<string>? SpecificationTemplate = null);


// ---------------------------------------------------------------------------
// Products — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>A product as returned by the merchant back-office.</summary>
/// <remarks>
/// <c>Sku</c>, <c>CostPrice</c> and <c>Specifications</c> are merchant-only fields and never appear
/// in a storefront response.
/// </remarks>
public sealed record ProductDto(
    Guid Id,
    Guid CategoryId,
    string Name,
    string? NameEn,
    string? Description,
    decimal Price,
    decimal? CompareAtPrice,
    int Stock,
    bool IsActive,
    string? PrimaryImageUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string ShortId,
    string? MiniAppProductUrl,
    string? Sku,
    decimal? CostPrice,
    IReadOnlyList<ProductSpecificationDto> Specifications);

/// <summary>Request body of <c>POST /merchant/products</c>.</summary>
/// <remarks>
/// <c>CompareAtPrice</c> is optional; when present it must be strictly greater than <c>Price</c>,
/// otherwise the request fails with <c>invalid_compare_at_price</c>. <c>Sku</c> is unique per shop
/// (<c>409 sku_taken</c>). <c>Specifications</c> is at most 30 rows, each key 1..64 and each value
/// 1..512 characters after trimming.
/// </remarks>
public sealed record CreateProductRequest(
    Guid CategoryId,
    string Name,
    string? NameEn,
    string? Description,
    decimal Price,
    decimal? CompareAtPrice,
    int Stock,
    bool? IsActive,
    string? Sku = null,
    decimal? CostPrice = null,
    IReadOnlyList<ProductSpecificationDto>? Specifications = null);

/// <summary>Request body of <c>PATCH /merchant/products/{id}</c> — every field optional.</summary>
/// <remarks>
/// <c>CompareAtPrice</c> follows "absent = unchanged" PATCH semantics: omitting it keeps the stored
/// value, and because a nullable field cannot distinguish "absent" from an explicit JSON <c>null</c>,
/// clearing is expressed with <c>ClearCompareAtPrice: true</c> — which sets the column to <c>null</c>
/// and skips the compare-at validation. A supplied <c>CompareAtPrice</c> (with
/// <c>ClearCompareAtPrice</c> not <c>true</c>) is validated against the effective price after the
/// patch, so lowering <c>Price</c> below the stored compare-at price is refused.
/// <para>
/// <c>ClearSku</c> and <c>ClearCostPrice</c> are the same escape hatch for the two merchant-only
/// scalars. <c>Specifications</c> follows list semantics: omitted (<c>null</c>) leaves the sheet
/// untouched, an empty array clears it.
/// </para>
/// </remarks>
public sealed record UpdateProductRequest(
    Guid? CategoryId,
    string? Name,
    string? NameEn,
    string? Description,
    decimal? Price,
    decimal? CompareAtPrice = null,
    bool? ClearCompareAtPrice = null,
    bool? IsActive = null,
    string? Sku = null,
    decimal? CostPrice = null,
    IReadOnlyList<ProductSpecificationDto>? Specifications = null,
    bool? ClearSku = null,
    bool? ClearCostPrice = null);


/// <summary>Request body of <c>POST /merchant/products/{id}/stock-adjust</c>.</summary>
public sealed record StockAdjustRequest(int Delta, string? Reason);

/// <summary>Result of a stock adjustment.</summary>
public sealed record StockAdjustResult(Guid ProductId, int Stock, int Delta);

// ---------------------------------------------------------------------------
// Product images — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>A product image as returned by the merchant back-office.</summary>
public sealed record ProductImageDto(
    Guid Id,
    Guid ProductId,
    string StoragePath,
    string Url,
    string? AltText,
    int SortOrder,
    bool IsPrimary);

/// <summary>Request body of <c>PATCH /merchant/products/{id}/images/{imageId}</c>.</summary>
public sealed record UpdateProductImageRequest(string? AltText, int? SortOrder);

// ---------------------------------------------------------------------------
// Customers & tags — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>A customer as returned by the merchant back-office.</summary>
public sealed record CustomerDto(
    Guid Id,
    long TelegramUserId,
    string? TelegramUsername,
    string? DisplayName,
    string? Phone,
    string? Notes,
    IReadOnlyList<TagDto> Tags,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

/// <summary>Request body of <c>POST /merchant/customers</c>.</summary>
public sealed record CreateCustomerRequest(
    long TelegramUserId,
    string? DisplayName,
    string? Phone,
    string? Notes,
    string? TelegramUsername = null);

/// <summary>Request body of <c>PATCH /merchant/customers/{id}</c> — every field optional.</summary>
public sealed record UpdateCustomerRequest(
    string? DisplayName,
    string? Phone,
    string? Notes,
    string? TelegramUsername = null);

/// <summary>A tag as returned by the merchant back-office.</summary>
public sealed record TagDto(Guid Id, string Name, DateTimeOffset CreatedAt);

/// <summary>Request body of <c>POST /merchant/tags</c>.</summary>
public sealed record CreateTagRequest(string Name);

/// <summary>Request body of <c>POST /merchant/customers/{id}/tags</c>.</summary>
public sealed record AttachTagRequest(Guid TagId);

/// <summary>
/// Response body of <c>POST /merchant/customers/{id}/refresh-telegram</c> (W6-3): the handle the shop holds now,
/// plus whether a live Bot API <c>getChat</c> read succeeded during this call. <c>telegramUsername</c> is always
/// the database value; <c>synced</c> is false on cooldown, timeout, chat-not-found and an unconfigured token.
/// </summary>
public sealed record CustomerTelegramRefreshDto(string? TelegramUsername, bool Synced);

/// <summary>One order in a customer's order history.</summary>
public sealed record CustomerOrderDto(
    Guid Id,
    int OrderNumber,
    string Status,
    decimal TotalAmount,
    string Currency,
    string? Note,
    DateTimeOffset PlacedAt);

// ---------------------------------------------------------------------------
// Settings — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>One shop setting. <see cref="Value"/> is an arbitrary JSON document.</summary>
public sealed record ShopSettingDto(string Key, string Value);

/// <summary>Request body of <c>PUT /merchant/settings</c> — replaces the whole set.</summary>
public sealed record UpdateSettingsRequest(IReadOnlyList<ShopSettingDto> Settings);
