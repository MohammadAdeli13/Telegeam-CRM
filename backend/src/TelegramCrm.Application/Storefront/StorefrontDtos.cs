using System.Text.Json.Serialization;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.Application.Storefront;

/// <summary>Public shop metadata returned by <c>GET /storefront/{shopSlug}</c>.</summary>
public sealed record StorefrontShopDto(
    Guid Id,
    string Slug,
    string Name,
    string DefaultLanguage,
    string Currency,
    string? LogoUrl,
    string? DefaultProductImageUrl,
    bool RequireOrderApproval,
    bool ShowStockCount,
    int LowStockThreshold,
    bool EnableCardToCard,
    bool EnablePayOnDelivery,
    string? CardNumber,
    string? CardHolderName,
    string? BankName,
    string? MiniAppUrl,
    string? StoreBio,
    string? SupportTelegram,
    IReadOnlyList<StorefrontSupportAccountDto> SupportTelegramAccounts,
    string? SupportPhone,
    IReadOnlyList<string> SupportPhones,
    string? SupportEmail,
    IReadOnlyList<string> SupportEmails,
    string? TelegramChannel,
    IReadOnlyList<string> TelegramChannels,
    string? Instagram,
    IReadOnlyList<string> Instagrams,
    string? Website,
    IReadOnlyList<string> Websites,
    string? WorkingHours,
    string? ShopAddress,
    string? ShippingNote,
    IReadOnlyList<StorefrontCustomFieldDto> CustomFields,
    bool AllowPublicWebCatalog);

/// <summary>
/// One support Telegram account of the shop (W6-8): a validated, normalised bare handle plus the merchant's
/// optional role text («پشتیبانی فنی»), which is <c>null</c> when unset.
/// </summary>
public sealed record StorefrontSupportAccountDto(string? Label, string Username);

/// <summary>One merchant-authored public label/value pair shown on the storefront «About &amp; Support» page.</summary>
public sealed record StorefrontCustomFieldDto(string Key, string Value);

/// <summary>Active delivery method shown at storefront checkout.</summary>
public sealed record StorefrontShippingMethodDto(
    Guid Id,
    string Name,
    string? Description,
    decimal Price,
    decimal? FreeAboveAmount,
    bool IsPayAtDestination,
    bool RequiresAddress,
    string? EstimatedDaysText,
    int SortOrder);

/// <summary>A saved delivery address of the authenticated customer.</summary>
public sealed record CustomerAddressDto(
    Guid Id,
    string Title,
    string RecipientName,
    string? Phone,
    string Province,
    string City,
    string AddressLine,
    string? Plaque,
    string? Unit,
    string? PostalCode,
    bool IsDefault,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

/// <summary>Request body of <c>POST /storefront/{shopSlug}/addresses</c>.</summary>
/// <remarks>
/// <c>Phone</c> is optional (W5-2): the contact number is captured once at checkout, not in the address form.
/// It leads the optional parameter tail so the address fields stay required in the OpenAPI contract.
/// </remarks>
public sealed record CreateCustomerAddressRequest(
    string Title,
    string RecipientName,
    string Province,
    string City,
    string AddressLine,
    string? Phone = null,
    string? Plaque = null,
    string? Unit = null,
    string? PostalCode = null,
    bool? IsDefault = null);

/// <summary>Request body of <c>PATCH /storefront/{shopSlug}/addresses/{id}</c>.</summary>
public sealed record UpdateCustomerAddressRequest(
    string? Title = null,
    string? RecipientName = null,
    string? Phone = null,
    string? Province = null,
    string? City = null,
    string? AddressLine = null,
    string? Plaque = null,
    string? Unit = null,
    string? PostalCode = null,
    bool? IsDefault = null);

/// <summary>Active category shown in the storefront.</summary>
public sealed record StorefrontCategoryDto(
    Guid Id,
    string Name,
    string? NameEn,
    string Slug,
    int SortOrder,
    Guid? ParentCategoryId);

/// <summary>
/// One storefront chip of the shared global taxonomy (v0.11.0 contract §4.2, owner decision D2):
/// a childless <c>GlobalCategory</c> ("leaf") that has at least one active product in this shop.
/// <c>RootId</c>/<c>RootTitleFa</c> point at the depth-1 group header the chip is rendered under;
/// a root that is itself childless (e.g. <c>other-products</c>) carries its own id and title.
/// </summary>
public sealed record StorefrontCategoryChipDto(
    Guid Id,
    string Slug,
    string NameFa,
    string NameEn,
    Guid RootId,
    string RootTitleFa,
    string PathFa,
    int ActiveProductCount,
    int SortOrder);

/// <summary>
/// Group header of the storefront chip panel (owner decision D2): roots are section headers only,
/// they are never clickable chips themselves.
/// </summary>
public sealed record StorefrontCategoryGroupDto(
    Guid RootId,
    string RootTitleFa,
    int RootSortOrder,
    IReadOnlyList<StorefrontCategoryChipDto> Categories);

/// <summary>
/// Payload of <c>GET /api/v1/storefront/{shopSlug}/category-groups</c> (v0.11.0 contract §4.2):
/// active global leaves with <c>activeProductCount &gt;= 1</c>, grouped under their root headers.
/// </summary>
public sealed record StorefrontCategoryGroupsDto(IReadOnlyList<StorefrontCategoryGroupDto> Groups);

/// <summary>Public image reference for a storefront product.</summary>
public sealed record StorefrontProductImageDto(
    Guid Id,
    string Url,
    string? AltText,
    int SortOrder,
    bool IsPrimary);

/// <summary>Compact product card returned by <c>GET /storefront/{shopSlug}/products</c>.</summary>
public sealed record StorefrontProductSummaryDto(
    Guid Id,
    // PR-1b: legacy tenant-category response field kept non-nullable (`Guid.Empty` when the column is
    // NULL) so the untouched frontend stays wire-compatible; deleted in PR-3.
    Guid CategoryId,
    string Name,
    string? NameEn,
    decimal Price,
    decimal? CompareAtPrice,
    int Stock,
    string? PrimaryImageUrl,
    string ShortId,
    bool IsFavorite = false,
    // v0.7.0 carry-over (slice 3): nullable + omitted when null, like `Variants` on the detail DTO, so a
    // variant-less card serializes byte-identically to the pre-variant payload. The mapper leaves both null
    // for a product with zero variant rows and sets real values as soon as any variant row exists.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? HasVariants = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? ActiveVariantCount = null);

/// <summary>One option axis value of a storefront variant (v0.7.0 §3.2). Merchant-only fields
/// (<c>Sku</c>, <c>CostPrice</c>) are structurally absent.</summary>
public sealed record StorefrontProductVariantOptionDto(
    Guid Id,
    string Name,
    string Value,
    string? AttributeCode,
    string? OptionValueCode,
    string? UnitCode,
    int SortOrder);

/// <summary>One active variant of a product detail (v0.7.0 §3.2). <c>CompareAtPrice</c> is the effective
/// strikethrough value (<c>DiscountBasePrice ?? CompareAtPrice</c> when greater than <c>Price</c>).</summary>
public sealed record StorefrontProductVariantDto(
    Guid Id,
    string Label,
    decimal? Price,
    decimal? CompareAtPrice,
    int Stock,
    string? ImageUrl,
    IReadOnlyList<StorefrontProductVariantOptionDto> Options,
    bool IsSubscribed = false,
    decimal EffectivePrice = 0m,
    bool InheritsBasePrice = false);

/// <summary>One structured specification item on the storefront PDP (v0.10.0 §4.3).
/// Unset optional fields are omitted from JSON (<c>WhenWritingNull</c>).</summary>
public sealed record StorefrontGlobalSpecificationItemDto(
    string AttributeCode,
    string TitleFa,
    string DataType,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? OptionLabelFa = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? DisplayValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UnitCode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? UnitSymbol = null);

/// <summary>One <c>GroupFa</c> bucket of the storefront PDP structured specification table (v0.10.0 §4.3).</summary>
public sealed record StorefrontGlobalSpecificationGroupDto(
    string GroupFa,
    IReadOnlyList<StorefrontGlobalSpecificationItemDto> Items);

/// <summary>Full product detail returned by <c>GET /storefront/{shopSlug}/products/{id}</c>.</summary>
public sealed record StorefrontProductDetailDto(
    Guid Id,
    // PR-1b: legacy tenant-category response field kept non-nullable (`Guid.Empty` when the column is
    // NULL) so the untouched frontend stays wire-compatible; deleted in PR-3.
    Guid CategoryId,
    string Name,
    string? NameEn,
    string? Description,
    decimal Price,
    decimal? CompareAtPrice,
    int Stock,
    IReadOnlyList<StorefrontProductImageDto> Images,
    string ShortId,
    string? MiniAppProductUrl,
    // PR-1 compatibility (locked): the legacy storefront members stay alive and populated so the
    // untouched frontend stays 100% green; PR-2 cuts the FE over to the global fields and PR-3
    // deletes the legacy members.
    IReadOnlyList<StorefrontCategoryDto> CategoryPath,
    IReadOnlyList<ProductSpecificationDto> Specifications,
    Guid GlobalCategoryId,
    string GlobalCategoryPathFa,
    string GlobalCategorySlug,
    IReadOnlyList<ProductCustomSpecificationDto> CustomSpecifications,
    bool IsSubscribed = false,
    IReadOnlyList<StorefrontProductVariantDto>? Variants = null,
    IReadOnlyList<StorefrontGlobalSpecificationGroupDto>? GlobalSpecificationGroups = null);

/// <summary>One product/quantity line in a cart validation or checkout request. <c>VariantId</c> is the
/// additive v0.7.0 trailing field: required when the product has variants, <c>null</c> otherwise.</summary>
public sealed record CartLineRequest(Guid ProductId, int Quantity, Guid? VariantId = null);

/// <summary>Request body of <c>POST /storefront/{shopSlug}/cart/validate</c>.</summary>
public sealed record ValidateCartRequest(
    IReadOnlyList<CartLineRequest> Items,
    Guid? ShippingMethodId = null);

/// <summary>Server-validated status of one cart line.</summary>
/// <remarks>
/// <c>NameEn</c> and <c>PrimaryImageUrl</c> were appended in v0.3.0-b so the reorder flow can rebuild a
/// complete cart line (name + image) from a validated order without a second product read. Both are null
/// when the product is not available, and both default to <c>null</c> so existing constructors still compile.
/// </remarks>
public sealed record ValidatedCartLineDto(
    Guid ProductId,
    string? ProductName,
    decimal UnitPrice,
    int RequestedQuantity,
    int AvailableStock,
    decimal LineTotal,
    bool IsAvailable,
    string? Issue,
    string? NameEn = null,
    string? PrimaryImageUrl = null,
    Guid? VariantId = null,
    string? VariantLabel = null,
    string? VariantImageUrl = null);

/// <summary>Response body of <c>POST /storefront/{shopSlug}/cart/validate</c>.</summary>
public sealed record CartValidationResponse(
    bool IsValid,
    decimal SubtotalAmount,
    decimal ShippingAmount,
    bool IsShippingPayAtDestination,
    decimal TotalAmount,
    string Currency,
    IReadOnlyList<ValidatedCartLineDto> Items);

/// <summary>Request body of <c>POST /storefront/{shopSlug}/orders</c>.</summary>
public sealed record PlaceOrderRequest(
    IReadOnlyList<CartLineRequest> Items,
    string? Note = null,
    string? Phone = null,
    Guid? AddressId = null,
    Guid? ShippingMethodId = null,
    string? PaymentMethod = null,
    string? CouponCode = null);
