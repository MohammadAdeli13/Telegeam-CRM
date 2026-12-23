using System.Text.Json.Serialization;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Enums;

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
    bool EnableCardToCard,
    bool EnablePayOnDelivery,
    string? CardNumber,
    string? CardHolderName,
    string? BankName,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string? MiniAppUrl,
    string? TelegramChannel = null,
    bool AllowPublicWebCatalog = false);

/// <summary>Request body of <c>PATCH /merchant/shop</c> — every field optional.</summary>
public sealed record UpdateMerchantShopRequest(
    string? Name = null,
    string? DefaultLanguage = null,
    string? Currency = null,
    bool? RequireOrderApproval = null,
    bool? ShowStockCount = null,
    bool? EnableCardToCard = null,
    bool? EnablePayOnDelivery = null,
    string? CardNumber = null,
    string? CardHolderName = null,
    string? BankName = null,
    int? LowStockThreshold = null,
    bool? AllowPublicWebCatalog = null)
{
    private string? _telegramChannel;

    public string? TelegramChannel
    {
        get => _telegramChannel;
        init
        {
            _telegramChannel = value;
            TelegramChannelSpecified = true;
        }
    }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool TelegramChannelSpecified { get; private init; }
}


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
    IReadOnlyList<CategorySpecificationDefinitionDto> SpecificationTemplate,
    IReadOnlyList<CategorySpecificationDefinitionDto> EffectiveSpecificationTemplate);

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
    IReadOnlyList<CategorySpecificationDefinitionDto>? SpecificationTemplate = null);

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
    IReadOnlyList<CategorySpecificationDefinitionDto>? SpecificationTemplate = null);


// ---------------------------------------------------------------------------
// Products — contract v1.2 §4.3
// ---------------------------------------------------------------------------

/// <summary>A product as returned by the merchant back-office.</summary>
/// <remarks>
/// <c>Sku</c>, <c>CostPrice</c>, <c>Specifications</c> and <c>DiscountBasePrice</c> are merchant-only fields and never
/// appear in a storefront response. <c>DiscountBasePrice</c> is the captured pre-discount base (W4): <c>null</c> means no
/// bulk discount is active, a value means <c>Price</c> was derived from it and «حذف تخفیف» restores it.
/// </remarks>
public sealed record ProductDto(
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
    bool IsActive,
    string? PrimaryImageUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string ShortId,
    string? MiniAppProductUrl,
    string? Sku,
    decimal? CostPrice,
    IReadOnlyList<ProductSpecificationDto> Specifications,
    // v0.10.0 §4.2 / v0.11.0 §6.2: global taxonomy link. Placed before the optional parameters so it
    // stays a required positional member: System.Text.Json's JsonSchemaExporter cannot materialize a
    // schema for a Guid positional parameter with a default value (OpenAPI export crashes).
    Guid GlobalCategoryId,
    decimal? DiscountBasePrice = null,
    int BackInStockWaiterCount = 0,
    // v0.7.0 PR-1 corrective F3 (§1.5): the derived display values for a variant product — minimum
    // active variant price / sum of active variant stocks (minimum over all variants when none is
    // active). Nullable and omitted when null, so a variant-less product serializes byte-identically
    // to its pre-variant payload; the base Price/Stock above stay the stored product-row values.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? EffectivePrice = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? EffectiveStock = null,
    // v0.10.0 §4.2 / v0.11.0 §6.2: global taxonomy link + structured specification values. After the
    // guarded M1.5 step `Products.GlobalCategoryId` is NOT NULL, so the id is non-nullable here.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? GlobalCategoryPathFa = null,
    bool HasStructuredValues = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<StructuredAttributeValueDto>? StructuredAttributeValues = null,
    // v0.11.0 §6.2 additive merchant read fields: the linked leaf's slug / allow-custom flag and the
    // merchant-authored free-form specification rows (sorted by position asc, [] when none).
    string GlobalCategorySlug = "",
    bool GlobalCategoryAllowCustomAttributes = false,
    IReadOnlyList<ProductCustomSpecificationRowDto>? CustomSpecifications = null);

/// <summary>
/// One merchant-authored free-form specification row as submitted by the merchant (v0.11.0 §3.3).
/// Trimmed; title 1..80 chars and unique per product case-insensitively, value 1..500 chars.
/// </summary>
public sealed record ProductCustomSpecificationDto(string Title, string Value);

/// <summary>One stored custom specification row on <see cref="ProductDto"/>: position is server-assigned, 0-based dense.</summary>
public sealed record ProductCustomSpecificationRowDto(string Title, string Value, int Position);

/// <summary>One stored structured specification value of a product as returned by the merchant API (§4.2).</summary>
/// <param name="AttributeCode">Global attribute code (e.g. <c>color</c>).</param>
/// <param name="DataType">Snapshot data type of the attribute: <c>select</c>, <c>number</c>, <c>boolean</c> or <c>text</c>.</param>
/// <param name="TextValue">Populated for <c>text</c> attributes.</param>
/// <param name="NumberValue">Populated for <c>number</c> attributes.</param>
/// <param name="BooleanValue">Populated for <c>boolean</c> attributes.</param>
/// <param name="OptionCode">Populated for <c>select</c> attributes.</param>
/// <param name="CustomText">Populated for a <c>select</c> attribute answered with the <c>allow_custom</c> text (§1.4).</param>
public sealed record StructuredAttributeValueDto(
    string AttributeCode,
    string DataType,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TextValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? NumberValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? BooleanValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? OptionCode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? CustomText = null);

/// <summary>One row of a submitted structured specification value set (§4.2, §3.2).</summary>
/// <param name="AttributeCode">Code of an attribute on the product's linked leaf.</param>
/// <param name="OptionCode">Option code for <c>select</c> attributes.</param>
/// <param name="NumberValue">Value for <c>number</c> attributes (numeric(18,4)).</param>
/// <param name="BooleanValue">Value for <c>boolean</c> attributes.</param>
/// <param name="TextValue">Value for <c>text</c> attributes.</param>
/// <param name="CustomText">Custom value for an <c>allow_custom</c> select attribute; exclusive with <paramref name="OptionCode"/>.</param>
public sealed record StructuredAttributeValueInputDto(
    string AttributeCode,
    string? OptionCode = null,
    decimal? NumberValue = null,
    bool? BooleanValue = null,
    string? TextValue = null,
    string? CustomText = null);

/// <summary>Request body of <c>POST /merchant/products</c>.</summary>
/// <remarks>
/// <c>CompareAtPrice</c> is optional; when present it must be strictly greater than <c>Price</c>,
/// otherwise the request fails with <c>invalid_compare_at_price</c>. <c>Sku</c> is unique per shop
/// (<c>409 sku_taken</c>). <c>Specifications</c> is at most 30 rows, each key 1..64 and each value
/// 1..512 characters after trimming.
/// <para>
/// <c>CategoryId</c> (the legacy tenant category) is OPTIONAL as of PR-1b: the PR-2 frontend cutover
/// removes the merchant product-form selector, so a create request may omit it (or send an explicit
/// <c>null</c>) and the product is filed only under its global taxonomy leaf. When present it is still
/// validated for tenant ownership (<c>category_not_found</c> for a missing or another shop's id).
/// </para>
/// </remarks>
public sealed record CreateProductRequest(
    string Name,
    string? NameEn,
    string? Description,
    decimal Price,
    int Stock,
    bool? IsActive,
    string? Sku = null,
    decimal? CostPrice = null,
    IReadOnlyList<ProductSpecificationDto>? Specifications = null,
    // Optional legacy tenant-category link (PR-1b). A nullable Guid MUST sit in the optional-parameter
    // block — a positional Guid with a default value crashes the JsonSchemaExporter during OpenAPI export.
    Guid? CategoryId = null,
    Guid? GlobalCategoryId = null,
    IReadOnlyList<StructuredAttributeValueInputDto>? StructuredAttributeValues = null,
    IReadOnlyList<ProductCustomSpecificationDto>? CustomSpecifications = null)
{
    /// <summary>Legacy API input; omitted by the product form and null unless explicitly supplied.</summary>
    public decimal? CompareAtPrice { get; init; }
}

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
    bool? ClearCostPrice = null)
{
    private Guid? _globalCategoryId;
    private IReadOnlyList<StructuredAttributeValueInputDto>? _structuredAttributeValues;

    /// <summary>
    /// True when the JSON body carried <c>globalCategoryId</c> (even as an explicit <c>null</c>).
    /// <c>System.Text.Json</c> only invokes an <c>init</c> setter for a property present in the
    /// payload, so this distinguishes "absent = unchanged" from "present-and-null = clear".
    /// </summary>
    [JsonIgnore]
    public bool GlobalCategoryIdSpecified { get; private set; }

    /// <summary>
    /// Link to a depth-3 global taxonomy leaf (v0.10.0 §3.1). Present-and-null clears the link and
    /// deletes all structured value rows atomically; omitted leaves the link untouched.
    /// </summary>
    public Guid? GlobalCategoryId
    {
        get => _globalCategoryId;
        init
        {
            _globalCategoryId = value;
            GlobalCategoryIdSpecified = true;
        }
    }

    /// <summary>True when the JSON body carried <c>structuredAttributeValues</c> (even as <c>[]</c>).</summary>
    [JsonIgnore]
    public bool StructuredAttributeValuesSpecified { get; private set; }

    /// <summary>
    /// Complete desired structured value set (v0.10.0 §3.2): omitted leaves the stored rows
    /// untouched, present (including an empty array) replaces the whole set atomically.
    /// </summary>
    public IReadOnlyList<StructuredAttributeValueInputDto>? StructuredAttributeValues
    {
        get => _structuredAttributeValues;
        init
        {
            _structuredAttributeValues = value;
            StructuredAttributeValuesSpecified = true;
        }
    }

    private IReadOnlyList<ProductCustomSpecificationDto>? _customSpecifications;

    /// <summary>True when the JSON body carried <c>customSpecifications</c> (even as <c>[]</c>).</summary>
    [JsonIgnore]
    public bool CustomSpecificationsSpecified { get; private set; }

    /// <summary>
    /// Complete desired custom specification set (v0.11.0 §3.3): omitted leaves the stored rows
    /// untouched, present (including an empty array) replaces the whole set atomically by
    /// delete-and-reinsert with server-assigned 0-based dense positions.
    /// </summary>
    public IReadOnlyList<ProductCustomSpecificationDto>? CustomSpecifications
    {
        get => _customSpecifications;
        init
        {
            _customSpecifications = value;
            CustomSpecificationsSpecified = true;
        }
    }
}


/// <summary>Request body of <c>POST /merchant/products/{id}/stock-adjust</c>.</summary>
public sealed record StockAdjustRequest(int Delta, string? Reason);

/// <summary>Result of a stock adjustment.</summary>
public sealed record StockAdjustResult(Guid ProductId, int Stock, int Delta);

// ---------------------------------------------------------------------------
// Product variants — v0.7.0 §3.1
// ---------------------------------------------------------------------------

/// <summary>One free-form axis value of a variant, as returned to the merchant back-office.</summary>
public sealed record ProductVariantOptionDto(
    Guid Id,
    string Name,
    string Value,
    string? AttributeCode,
    string? OptionValueCode,
    string? UnitCode,
    int SortOrder);

/// <summary>
/// A variant as returned by the merchant back-office. <c>Sku</c>/<c>CostPrice</c> are merchant-only and
/// never appear in a storefront response (§3.4). <c>ImageUrl</c> resolves variant image → product primary
/// image → tenant default, mirroring <see cref="ProductDto.PrimaryImageUrl"/>.
/// </summary>
public sealed record ProductVariantDto(
    Guid Id,
    Guid ProductId,
    string Label,
    string? Sku,
    decimal? Price,
    decimal? CompareAtPrice,
    decimal? DiscountBasePrice,
    decimal? CostPrice,
    int Stock,
    bool IsActive,
    int SortOrder,
    Guid? ImageId,
    string? ImageUrl,
    IReadOnlyList<ProductVariantOptionDto> Options,
    int BackInStockWaiterCount,
    ProductLowStockAlertState LowStockAlertState,
    decimal EffectivePrice,
    bool InheritsBasePrice,
    bool DigitalDeliveryEnabled,
    bool SyncStockWithCodePool);

/// <summary>Body of <c>POST /merchant/products/{id}/variants</c> and <c>PATCH …/{variantId}</c> (full upsert).</summary>
/// <remarks>
/// <c>Price</c> and <c>Stock</c> are always sent. <c>CompareAtPrice</c>/<c>CostPrice</c> follow
/// absent = unchanged semantics with <c>Clear…</c> escape hatches (same discipline as
/// <see cref="UpdateProductRequest"/>); <c>ImageId</c> likewise pairs with <c>ClearImage</c>.
/// <c>Options</c> is a full replace-set: <c>null</c> keeps the stored rows on update (none on create),
/// an empty array clears them. <c>Label</c> blank derives from the options. <c>Sku</c> blank/<c>null</c>
/// clears it on update.
/// </remarks>
public sealed record UpsertProductVariantRequest(
    decimal? Price,
    int Stock,
    string? Label = null,
    string? Sku = null,
    decimal? CompareAtPrice = null,
    bool? ClearCompareAtPrice = null,
    decimal? CostPrice = null,
    bool? ClearCostPrice = null,
    bool? IsActive = null,
    int? SortOrder = null,
    Guid? ImageId = null,
    bool? ClearImage = null,
    IReadOnlyList<ProductVariantOptionRequest>? Options = null,
    bool? PresetAxes = null);

/// <summary>One option row of an <see cref="UpsertProductVariantRequest"/>.</summary>
public sealed record ProductVariantOptionRequest(
    string Name = "",
    string Value = "",
    string? AttributeCode = null,
    string? OptionValueCode = null,
    string? UnitCode = null,
    int? SortOrder = null,
    string? OptionCode = null);

/// <summary>Body of <c>POST /merchant/products/{id}/variants/reorder</c>: the new <c>SortOrder</c> sequence.</summary>
public sealed record ReorderProductVariantsRequest(IReadOnlyList<Guid> VariantIds);

/// <summary>Body of <c>POST /merchant/products/{id}/variants/bulk</c>: one item per variant to create atomically.</summary>
/// <param name="Variants">Maximum 100 items; each carries its own options, price (nullable → inherits product price), and stock.</param>
/// <param name="PresetAxes">v0.10.0 §3.3 strict taxonomy-validated mode; <c>true</c> enables it, while absent, <c>null</c>, or <c>false</c> keeps the free-form path unchanged.</param>
public sealed record BulkCreateVariantsRequest(
    IReadOnlyList<CreateProductVariantRequest> Variants,
    bool? PresetAxes = null);

/// <summary>One row of <see cref="BulkCreateVariantsRequest"/>.</summary>
/// <param name="Label">Display label (defaulted to options joined when blank).</param>
/// <param name="Sku">Variant SKU; must be unique across the tenant's products when not null.</param>
/// <param name="Price">Variant price; <c>null</c> inherits the product's price.</param>
/// <param name="Stock">Initial stock.</param>
/// <param name="CompareAtPrice">Optional compare-at price.</param>
/// <param name="CostPrice">Optional cost price.</param>
/// <param name="IsActive">Active flag.</param>
/// <param name="SortOrder">Display order.</param>
/// <param name="Options">Variant option rows.</param>
/// <param name="PresetAxes">When true, strict preset-axis mode: each option must carry <c>attributeCode</c> + <c>optionCode</c> from the product's linked leaf (§3.3); default free-form.</param>
public sealed record CreateProductVariantRequest(
    string? Label = null,
    string? Sku = null,
    decimal? Price = null,
    int Stock = 0,
    decimal? CompareAtPrice = null,
    decimal? CostPrice = null,
    bool IsActive = true,
    int SortOrder = 0,
    IReadOnlyList<BulkVariantOptionDto>? Options = null,
    bool? PresetAxes = null);

/// <summary>One option row of a <see cref="CreateProductVariantRequest"/>.</summary>
/// <param name="Name">Option name, e.g. "Color".</param>
/// <param name="Value">Option value, e.g. "Red".</param>
/// <param name="AttributeCode">Optional attribute code.</param>
/// <param name="OptionValueCode">Optional option-value code.</param>
/// <param name="UnitCode">Optional unit code.</param>
/// <param name="SortOrder">Option sort order.</param>
/// <param name="OptionCode">Strict preset-axis option code (v0.10.0 §3.3); optional in free-form.</param>
public sealed record BulkVariantOptionDto(
    string Name = "",
    string Value = "",
    string? AttributeCode = null,
    string? OptionValueCode = null,
    string? UnitCode = null,
    int? SortOrder = null,
    string? OptionCode = null);

/// <summary>One row of <c>GET /merchant/products/{id}/stock-history</c> (v0.3.0-b7 §1.4).</summary>
/// <param name="Id">Row id.</param>
/// <param name="CreatedAtUtc">Event time, the ordering key.</param>
/// <param name="Delta">Signed change; <c>StockAfter - StockBefore</c>.</param>
/// <param name="StockBefore">Stock right before the change.</param>
/// <param name="StockAfter">Stock right after the change.</param>
/// <param name="Source"><c>ManualAdjustment</c>|<c>OrderPlaced</c>|<c>OrderCancelled</c>|<c>OrderExpired</c>.</param>
/// <param name="Reason">Merchant-entered reason, when one was given.</param>
/// <param name="OrderId">Order that caused the change, when any.</param>
/// <param name="OrderNumber">Present for order-driven movements, in the shop's own numbering.</param>
/// <param name="VariantId">The variant this movement belongs to, when variant-scoped.</param>
/// <param name="VariantLabel">Snapshot of the variant label at movement time.</param>
public sealed record StockMovementDto(
    Guid Id,
    DateTimeOffset CreatedAtUtc,
    int Delta,
    int StockBefore,
    int StockAfter,
    string Source,
    string? Reason,
    Guid? OrderId,
    int? OrderNumber,
    Guid? VariantId = null,
    string? VariantLabel = null);

/// <summary>Paged stock ledger of one product.</summary>
public sealed record StockHistoryDto(
    IReadOnlyList<StockMovementDto> Items,
    int Total,
    int Page,
    int PageSize);

// ---------------------------------------------------------------------------
// Bulk discount — W4, ADR-0008 §4
// ---------------------------------------------------------------------------

/// <summary>
/// Request body of <c>POST /merchant/products/discount</c>.
/// </summary>
/// <remarks>
/// Exactly one target is required: <paramref name="CategoryId"/> (which selects that category <em>and all its
/// descendants</em>) or a non-empty <paramref name="ProductIds"/> list of at most
/// <see cref="BulkDiscountLimits.MaxProductIds"/> ids. Both, neither, or an empty list is
/// <c>400 discount_target_required</c>. <paramref name="Mode"/> is parsed strictly (<c>percent</c>, <c>fixed</c>,
/// <c>clear</c>) and <paramref name="Value"/> is ignored for <c>clear</c>.
/// </remarks>
public sealed record BulkDiscountRequest(
    Guid? CategoryId,
    IReadOnlyList<Guid>? ProductIds,
    string? Mode,
    decimal? Value,
    // v0.11.0 §4.3: shared-taxonomy target (subtree over GlobalCategories.ParentId). Exactly one of
    // { globalCategoryId, categoryId, productIds }; both category keys -> 422 discount_target_conflict.
    Guid? GlobalCategoryId = null);

/// <summary>
/// One addressed product in a bulk-discount report.
/// </summary>
/// <param name="ProductId">The addressed id, echoed even when it does not exist in this shop.</param>
/// <param name="Name">Stored name; empty for a masked <c>not_found</c> row (no cross-tenant leak).</param>
/// <param name="OldPrice">Stored <c>Price</c> before the operation (0 for a masked <c>not_found</c> row).</param>
/// <param name="NewPrice">Price after the operation, or <c>null</c> when the row was skipped.</param>
/// <param name="Status"><c>updated</c> or <c>skipped</c>.</param>
/// <param name="Reason">
/// Why a row was skipped: <c>not_found</c>, <c>price_not_below_base</c>, <c>no_discount</c>, <c>unchanged</c>,
/// <c>compare_at_conflict</c>. <c>null</c> for an updated row.
/// </param>
public sealed record BulkDiscountItemDto(
    Guid ProductId,
    string Name,
    decimal OldPrice,
    decimal? NewPrice,
    string Status,
    string? Reason);

/// <summary>Response body of <c>POST /merchant/products/discount</c>.</summary>
/// <remarks>
/// One row per addressed product, ordered by (name, id). Validation outcomes are rows, not exceptions: the whole
/// operation commits in one transaction and a single skipped row never aborts the other writes.
/// </remarks>
public sealed record BulkDiscountResultDto(
    string Currency,
    int UpdatedCount,
    int SkippedCount,
    IReadOnlyList<BulkDiscountItemDto> Items,
    // v0.7.0 PR-1 corrective F2 (§2.4): how many variant rows this batch actually rewrote (0 for a
    // variant-less selection). Trailing optional keeps every existing construction source-compatible.
    int AffectedVariantCount = 0,
    // v0.11.0 §4.3: echoes the supplied taxonomy target key when the batch was addressed by globalCategoryId.
    Guid? GlobalCategoryId = null);

/// <summary>Fixed limits and codes of the bulk-discount surface.</summary>
public static class BulkDiscountLimits
{
    /// <summary>Maximum number of ids accepted in one request (each id is one row in the report).</summary>
    public const int MaxProductIds = 500;

    /// <summary>Lower bound of the <c>percent</c> mode (inclusive).</summary>
    public const decimal MinPercent = 1m;

    /// <summary>Upper bound of the <c>percent</c> mode (inclusive).</summary>
    public const decimal MaxPercent = 100m;

    /// <summary>Exclusive lower bound and inclusive upper bound of the <c>fixed</c> mode.</summary>
    public const decimal MaxFixedValue = 1_000_000_000m;

    public const string ModePercent = "percent";
    public const string ModeFixed = "fixed";
    public const string ModeClear = "clear";

    public const string StatusUpdated = "updated";
    public const string StatusSkipped = "skipped";

    public const string ReasonNotFound = "not_found";
    public const string ReasonPriceNotBelowBase = "price_not_below_base";
    public const string ReasonNoDiscount = "no_discount";
    public const string ReasonUnchanged = "unchanged";
    public const string ReasonCompareAtConflict = "compare_at_conflict";
    public const string ReasonFixedExceedsPrice = "fixed_discount_exceeds_price";
}

// ---------------------------------------------------------------------------
// QR + prepared channel post — W5, ADR-0008 §5
// ---------------------------------------------------------------------------

/// <summary>
/// Response body of <c>POST /merchant/products/{id}/channel-post</c>.
/// </summary>
/// <param name="Title">Raw product name — the Bot API never parses a title, so it is not HTML-encoded.</param>
/// <param name="PriceLabel">Localised money string, e.g. «۱٬۰۰۰ تومان» / "1,000 Toman".</param>
/// <param name="ImageUrl">
/// The <em>relative</em> same-origin media path (<c>/files/…</c>) used for the in-panel preview and the download
/// control. It is never sent to Telegram: this deployment has no absolute public media base, and
/// <c>InlineQueryResultPhoto</c> would additionally require a JPEG <c>photo_url</c> while uploads accept PNG/WebP.
/// </param>
/// <param name="DeepLink">Product Mini App link; also the <c>href</c> of the caption anchor.</param>
/// <param name="CaptionHtml">HTML caption for <c>parse_mode = HTML</c>; every interpolated value is encoded.</param>
/// <param name="CaptionText">The same caption as plain text, for «کپی متن پست».</param>
/// <param name="FollowUpHtml">
/// The overflow the caption had to drop — the specification bullets and/or the description — exactly as the worker
/// sends it as the second message with <c>parse_mode = HTML</c>; <c>null</c> when the complete body fitted in one
/// message (v0.4.1-contract §A.6).
/// </param>
/// <param name="FollowUpText">Plain-text twin of <paramref name="FollowUpHtml"/>; <c>null</c> whenever it is.</param>
/// <param name="Prepared">True when the Bot API returned a single-use prepared message id.</param>
/// <param name="PreparedMessageId">Id to hand to <c>WebApp.shareMessage</c>; <c>null</c> when <paramref name="Prepared"/> is false.</param>
/// <param name="ExpiresAt">Informational expiry of the prepared id, when Telegram returned one.</param>
/// <param name="Description">Trimmed product description; rendered after the specification lines.</param>
/// <param name="Images">Relative same-origin image URLs, primary first, then by sort order.</param>
/// <param name="Specifications">The product's specification rows, ordered by the effective category template.</param>
/// <param name="CompareAtPriceLabel">Localised strike-through price when a discount is active; otherwise null.</param>
/// <param name="DiscountPercent">Discount percentage relative to the effective compare-at price; otherwise null.</param>
/// <param name="MiniAppProductUrl">The product deep link, repeated for clients that render the link separately.</param>
public sealed record ChannelPostDto(
    string Title,
    string PriceLabel,
    string? ImageUrl,
    string DeepLink,
    string CaptionHtml,
    string CaptionText,
    string? FollowUpHtml,
    string? FollowUpText,
    bool Prepared,
    string? PreparedMessageId,
    DateTimeOffset? ExpiresAt,
    string? Description,
    IReadOnlyList<string> Images,
    IReadOnlyList<ProductSpecificationDto> Specifications,
    string? CompareAtPriceLabel,
    decimal? DiscountPercent,
    string MiniAppProductUrl);

public sealed record ChannelSendResultDto(long MessageId, string? ChatTitle, int MediaCount);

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

/// <summary>
/// Purchase statistics of one customer (W3, ADR-0008 §3): cancelled orders are ignored, and the total is
/// normalised to the shop's current currency. Orders whose currency the system cannot convert (USD/EUR against
/// IRT/IRR, or USD↔EUR) are excluded from <see cref="TotalSpent"/> and reported through
/// <see cref="UnconvertedOrderCount"/> so the merchant never reads a silently wrong number.
/// </summary>
public sealed record CustomerStatsDto(
    int OrderCount,
    decimal TotalSpent,
    string Currency,
    DateTimeOffset? LastOrderAt,
    int UnconvertedOrderCount);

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
    DateTimeOffset UpdatedAt,
    CustomerStatsDto Stats);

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
