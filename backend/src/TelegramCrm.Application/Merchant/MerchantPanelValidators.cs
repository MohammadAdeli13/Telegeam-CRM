using System.Text.Json;
using FluentValidation;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.Application.Merchant;

/// <summary>Validates <c>PATCH /merchant/shop</c>.</summary>
public sealed class UpdateMerchantShopRequestValidator : AbstractValidator<UpdateMerchantShopRequest>
{
    public UpdateMerchantShopRequestValidator()
    {
        RuleFor(x => x.Name)
            .NotEmpty()
            .MaximumLength(120)
            .When(x => x.Name is not null);

        RuleFor(x => x.DefaultLanguage)
            .Must(v => v is "fa" or "en")
            .WithMessage("DefaultLanguage must be 'fa' or 'en'.")
            .When(x => x.DefaultLanguage is not null);

        RuleFor(x => x.Currency)
            .Must(ShopCurrencies.IsSupported)
            .WithMessage("Currency must be one of: IRT, IRR, USD, EUR.")
            .When(x => x.Currency is not null);

        RuleFor(x => x.LowStockThreshold)
            .InclusiveBetween(0, 999)
            .WithMessage("LowStockThreshold must be between 0 and 999 (0 disables the low-stock badge).")
            .When(x => x.LowStockThreshold.HasValue);

        RuleFor(x => x.CardNumber)
            .MaximumLength(32)
            .Matches(@"^[0-9\-\s]{12,25}$")
            .WithMessage("CardNumber must contain 12 to 25 digits, spaces, or hyphens.")
            .When(x => !string.IsNullOrWhiteSpace(x.CardNumber));

        RuleFor(x => x.CardHolderName).MaximumLength(120);
        RuleFor(x => x.BankName).MaximumLength(80);
    }
}

/// <summary>Validates <c>POST /merchant/shipping-methods</c>.</summary>
public sealed class CreateShippingMethodRequestValidator : AbstractValidator<CreateShippingMethodRequest>
{
    public CreateShippingMethodRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(120);
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Price).GreaterThanOrEqualTo(0m);
        RuleFor(x => x.FreeAboveAmount).GreaterThanOrEqualTo(0m).When(x => x.FreeAboveAmount.HasValue);
        RuleFor(x => x.EstimatedDaysText).MaximumLength(80);
        RuleFor(x => x.SortOrder).GreaterThanOrEqualTo(0).When(x => x.SortOrder.HasValue);
    }
}

/// <summary>Validates <c>PATCH /merchant/shipping-methods/{id}</c>.</summary>
public sealed class UpdateShippingMethodRequestValidator : AbstractValidator<UpdateShippingMethodRequest>
{
    public UpdateShippingMethodRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(120).When(x => x.Name is not null);
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Price).GreaterThanOrEqualTo(0m).When(x => x.Price.HasValue);
        RuleFor(x => x.FreeAboveAmount).GreaterThanOrEqualTo(0m).When(x => x.FreeAboveAmount.HasValue);
        RuleFor(x => x.EstimatedDaysText).MaximumLength(80);
        RuleFor(x => x.SortOrder).GreaterThanOrEqualTo(0).When(x => x.SortOrder.HasValue);
    }
}

/// <summary>Validates <c>POST /merchant/categories</c> (contract v1.2 §4.3).</summary>
public sealed class CreateCategoryRequestValidator : AbstractValidator<CreateCategoryRequest>
{
    public CreateCategoryRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(120);
        RuleFor(x => x.NameEn).MaximumLength(120);
        RuleFor(x => x.Slug)
            .NotEmpty()
            .MaximumLength(40)
            .Matches("^[a-z0-9-]+$")
            .WithMessage("Slug may only contain lowercase letters, digits and hyphens.");
        RuleFor(x => x.SortOrder).GreaterThanOrEqualTo(0).When(x => x.SortOrder.HasValue);
        RuleFor(x => x.SpecificationTemplate).Custom((keys, context) =>
        {
            foreach (var (field, messages) in CategorySpecificationTemplate.Errors(keys))
            {
                foreach (var message in messages)
                {
                    context.AddFailure(new FluentValidation.Results.ValidationFailure(field, message)
                    {
                        ErrorCode = CategorySpecificationTemplate.InvalidCode,
                    });
                }
            }
        });
    }
}

/// <summary>Validates <c>PATCH /merchant/categories/{id}</c>.</summary>
public sealed class UpdateCategoryRequestValidator : AbstractValidator<UpdateCategoryRequest>
{
    public UpdateCategoryRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(120).When(x => x.Name is not null);
        RuleFor(x => x.NameEn).MaximumLength(120);
        RuleFor(x => x.Slug)
            .MaximumLength(40)
            .Matches("^[a-z0-9-]+$")
            .WithMessage("Slug may only contain lowercase letters, digits and hyphens.")
            .When(x => x.Slug is not null);
        RuleFor(x => x.SortOrder).GreaterThanOrEqualTo(0).When(x => x.SortOrder.HasValue);

        RuleFor(x => x.SpecificationTemplate).Custom((keys, context) =>
        {
            foreach (var (field, messages) in CategorySpecificationTemplate.Errors(keys))
            {
                foreach (var message in messages)
                {
                    context.AddFailure(new FluentValidation.Results.ValidationFailure(field, message)
                    {
                        ErrorCode = CategorySpecificationTemplate.InvalidCode,
                    });
                }
            }
        });

        // A Guid? cannot express "explicit null", so the clear flag carries the intent; sending both
        // is ambiguous and is refused on `parentCategoryId` (contract §1.2/§1.3).
        RuleFor(x => x.ParentCategoryId)
            .Must(parentCategoryId => parentCategoryId is null)
            .WithMessage("Send either parentCategoryId or clearParentCategory, not both.")
            .When(x => x.ClearParentCategory == true);
    }
}

/// <summary>Validates <c>POST /merchant/products</c>.</summary>
public sealed class CreateProductRequestValidator : AbstractValidator<CreateProductRequest>
{
    public CreateProductRequestValidator()
    {
        RuleFor(x => x.CategoryId).NotEmpty().When(x => x.CategoryId.HasValue);
        RuleFor(x => x.Name).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Description).MaximumLength(4000);
        RuleFor(x => x.Price).GreaterThanOrEqualTo(0m);
        RuleFor(x => x.Stock).GreaterThanOrEqualTo(0);
        // v0.10.0 §3.1: taxonomy link + structured value set shape (semantic rules live in the service).
        // v0.11.0 §6.3: an empty globalCategoryId is NOT a 400 here — it flows to
        // ProductAttributeValueService.ResolveLeafAsync, which answers 422 invalid_global_category_id.
        RuleFor(x => x.StructuredAttributeValues)
            .Custom(StructuredValueShapeValidation.ValidateRows);
        // A SKU that is present but blank is a 400 on `sku` — never a silent null (contract §2.3).
        RuleFor(x => x.Sku)
            .NotEmpty()
            .WithMessage("Sku must not be blank; omit the field instead of sending an empty value.")
            .When(x => x.Sku is not null);
        RuleFor(x => x.Sku)
            .Must(sku => sku!.Trim().Length <= 64)
            .WithMessage("Sku must be at most 64 characters after trimming.")
            .When(x => !string.IsNullOrWhiteSpace(x.Sku));
        RuleFor(x => x.CostPrice)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("CostPrice must not be negative.")
            .When(x => x.CostPrice.HasValue);

        RuleFor(x => x.Specifications)
            .Must(rows => rows is null || rows.Count <= ProductSpecifications.MaxRows)
            .WithMessage($"Specifications may contain at most {ProductSpecifications.MaxRows} rows.");
        RuleFor(x => x.Specifications)
            .Must(ProductSpecificationRules.HasUniqueKeys)
            .WithMessage("Specification keys must be unique inside one product's sheet.");

        // Contract §2.4: a row that is present as `null` is a validation failure, never a 500 — a
        // RuleForEach/ChildRules chain dereferences the row and would throw before a 400 could be built.
        // The failures carry the frozen keys `specifications[i].key` / `specifications[i].value`.
        RuleFor(x => x.Specifications)
            .Custom((rows, context) =>
            {
                if (rows is null)
                {
                    return;
                }

                for (var index = 0; index < rows.Count; index++)
                {
                    var row = rows[index];
                    if (row is null)
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            "Every specification row needs a key and a value.");
                        continue;
                    }

                    var key = row.Key;
                    if (string.IsNullOrWhiteSpace(key))
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            "Every specification row needs a key.");
                    }
                    else if (key.Trim().Length > ProductSpecifications.MaxKeyLength)
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            $"Specification keys must be at most {ProductSpecifications.MaxKeyLength} characters after trimming.");
                    }

                    // A choice row may carry only its selections; `value` is derived on serialisation.
                    var selections = row.Values?
                        .Where(selection => !string.IsNullOrWhiteSpace(selection))
                        .Select(selection => selection.Trim())
                        .ToArray() ?? [];
                    var value = selections.Length == 0 ? row.Value : string.Join("، ", selections);
                    if (string.IsNullOrWhiteSpace(value))
                    {
                        context.AddFailure(
                            $"specifications[{index}].value",
                            "Every specification row needs a value.");
                    }
                    else if (value.Trim().Length > ProductSpecifications.MaxValueLength)
                    {
                        context.AddFailure(
                            $"specifications[{index}].value",
                            $"Specification values must be at most {ProductSpecifications.MaxValueLength} characters after trimming.");
                    }
                }
            });
    }
}

/// <summary>Validates <c>PATCH /merchant/products/{id}</c>.</summary>
public sealed class UpdateProductRequestValidator : AbstractValidator<UpdateProductRequest>
{
    public UpdateProductRequestValidator()
    {
        RuleFor(x => x.CategoryId).NotEmpty().When(x => x.CategoryId.HasValue);
        RuleFor(x => x.Name).NotEmpty().MaximumLength(200).When(x => x.Name is not null);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Description).MaximumLength(4000);
        RuleFor(x => x.Price).GreaterThanOrEqualTo(0m).When(x => x.Price.HasValue);
        // v0.10.0 §3.1: PATCH is a replace-set; shape rules mirror create, semantics in the service.
        // v0.11.0 §6.3: an empty globalCategoryId (or an explicit null) flows to ProductService.Update /
        // ResolveLeafAsync so both answer 422 invalid_global_category_id instead of a 400 field error.
        RuleFor(x => x.StructuredAttributeValues)
            .Custom(StructuredValueShapeValidation.ValidateRows);
        // A SKU that is present but blank is a 400 on `sku` — never a silent null (contract §2.5).
        RuleFor(x => x.Sku)
            .NotEmpty()
            .WithMessage("Sku must not be blank; omit the field instead of sending an empty value.")
            .When(x => x.Sku is not null);
        RuleFor(x => x.Sku)
            .Must(sku => sku!.Trim().Length <= 64)
            .WithMessage("Sku must be at most 64 characters after trimming.")
            .When(x => !string.IsNullOrWhiteSpace(x.Sku));
        RuleFor(x => x.Sku)
            .Must(sku => sku is null)
            .WithMessage("Send either sku or clearSku, not both.")
            .When(x => x.ClearSku == true);
        RuleFor(x => x.CostPrice)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("CostPrice must not be negative.")
            .When(x => x.CostPrice.HasValue);
        RuleFor(x => x.CostPrice)
            .Must(costPrice => costPrice is null)
            .WithMessage("Send either costPrice or clearCostPrice, not both.")
            .When(x => x.ClearCostPrice == true);

        RuleFor(x => x.Specifications)
            .Must(rows => rows is null || rows.Count <= ProductSpecifications.MaxRows)
            .WithMessage($"Specifications may contain at most {ProductSpecifications.MaxRows} rows.");
        RuleFor(x => x.Specifications)
            .Must(ProductSpecificationRules.HasUniqueKeys)
            .WithMessage("Specification keys must be unique inside one product's sheet.");

        // Contract §2.4: a row that is present as `null` is a validation failure, never a 500 — a
        // RuleForEach/ChildRules chain dereferences the row and would throw before a 400 could be built.
        // The failures carry the frozen keys `specifications[i].key` / `specifications[i].value`.
        RuleFor(x => x.Specifications)
            .Custom((rows, context) =>
            {
                if (rows is null)
                {
                    return;
                }

                for (var index = 0; index < rows.Count; index++)
                {
                    var row = rows[index];
                    if (row is null)
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            "Every specification row needs a key and a value.");
                        continue;
                    }

                    var key = row.Key;
                    if (string.IsNullOrWhiteSpace(key))
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            "Every specification row needs a key.");
                    }
                    else if (key.Trim().Length > ProductSpecifications.MaxKeyLength)
                    {
                        context.AddFailure(
                            $"specifications[{index}].key",
                            $"Specification keys must be at most {ProductSpecifications.MaxKeyLength} characters after trimming.");
                    }

                    // A choice row may carry only its selections; `value` is derived on serialisation.
                    var selections = row.Values?
                        .Where(selection => !string.IsNullOrWhiteSpace(selection))
                        .Select(selection => selection.Trim())
                        .ToArray() ?? [];
                    var value = selections.Length == 0 ? row.Value : string.Join("، ", selections);
                    if (string.IsNullOrWhiteSpace(value))
                    {
                        context.AddFailure(
                            $"specifications[{index}].value",
                            "Every specification row needs a value.");
                    }
                    else if (value.Trim().Length > ProductSpecifications.MaxValueLength)
                    {
                        context.AddFailure(
                            $"specifications[{index}].value",
                            $"Specification values must be at most {ProductSpecifications.MaxValueLength} characters after trimming.");
                    }
                }
            });
    }
}


/// <summary>Validates <c>POST /merchant/products/{id}/stock-adjust</c>.</summary>
public sealed class StockAdjustRequestValidator : AbstractValidator<StockAdjustRequest>
{
    public StockAdjustRequestValidator()
    {
        RuleFor(x => x.Delta)
            .NotEqual(0)
            .WithMessage("Delta must be a non-zero integer.");
        RuleFor(x => x.Reason).MaximumLength(500);
    }
}

/// <summary>Validates <c>PATCH /merchant/products/{id}/images/{imageId}</c>.</summary>
public sealed class UpdateProductImageRequestValidator : AbstractValidator<UpdateProductImageRequest>
{
    public UpdateProductImageRequestValidator()
    {
        RuleFor(x => x.AltText).MaximumLength(300);
        RuleFor(x => x.SortOrder).GreaterThanOrEqualTo(0).When(x => x.SortOrder.HasValue);
    }
}

/// <summary>Validates <c>POST /merchant/customers</c>.</summary>
public sealed class CreateCustomerRequestValidator : AbstractValidator<CreateCustomerRequest>
{
    public CreateCustomerRequestValidator()
    {
        RuleFor(x => x.TelegramUserId).GreaterThan(0);
        RuleFor(x => x.TelegramUsername)
            .MaximumLength(64)
            .Must(TelegramUsernameHelper.IsValid)
            .WithMessage("TelegramUsername must be 4-32 characters starting with a letter (letters, digits, underscore).")
            .When(x => !string.IsNullOrWhiteSpace(x.TelegramUsername));
        RuleFor(x => x.DisplayName).MaximumLength(200);
        RuleFor(x => x.Phone)
            .MaximumLength(20)
            .Matches(@"^\+[1-9]\d{6,14}$")
            .WithMessage("Phone must be E.164 (e.g. +989121234567).")
            .When(x => !string.IsNullOrWhiteSpace(x.Phone));
        RuleFor(x => x.Notes).MaximumLength(2000);
    }
}

/// <summary>Validates <c>PATCH /merchant/customers/{id}</c>.</summary>
public sealed class UpdateCustomerRequestValidator : AbstractValidator<UpdateCustomerRequest>
{
    public UpdateCustomerRequestValidator()
    {
        RuleFor(x => x.TelegramUsername)
            .MaximumLength(64)
            .Must(TelegramUsernameHelper.IsValid)
            .WithMessage("TelegramUsername must be 4-32 characters starting with a letter (letters, digits, underscore).")
            .When(x => !string.IsNullOrWhiteSpace(x.TelegramUsername));
        RuleFor(x => x.DisplayName).MaximumLength(200);
        RuleFor(x => x.Phone)
            .MaximumLength(20)
            .Matches(@"^\+[1-9]\d{6,14}$")
            .WithMessage("Phone must be E.164 (e.g. +989121234567).")
            .When(x => !string.IsNullOrWhiteSpace(x.Phone));
        RuleFor(x => x.Notes).MaximumLength(2000);
    }
}

/// <summary>Validates <c>POST /merchant/tags</c>.</summary>
public sealed class CreateTagRequestValidator : AbstractValidator<CreateTagRequest>
{
    public CreateTagRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(60);
    }
}

/// <summary>Validates <c>POST /merchant/customers/{id}/tags</c>.</summary>
public sealed class AttachTagRequestValidator : AbstractValidator<AttachTagRequest>
{
    public AttachTagRequestValidator()
    {
        RuleFor(x => x.TagId).NotEmpty();
    }
}

/// <summary>Validates <c>PUT /merchant/settings</c>.</summary>
public sealed class UpdateSettingsRequestValidator : AbstractValidator<UpdateSettingsRequest>
{
    /// <summary>
    /// The <c>ShopSettings.Key</c> column width (varchar 120). A key may carry surrounding spaces, so this guards
    /// the raw value; without it a padded key that trims to 64 characters would fail at the INSERT instead.
    /// </summary>
    private const int _maxRawSettingKeyLength = 120;

    public UpdateSettingsRequestValidator()
    {
        RuleFor(x => x.Settings).NotNull();
        RuleForEach(x => x.Settings).ChildRules(setting =>
        {
            // W8-7: the key is the field NAME a buyer sees, so every rule below runs on the trimmed form the
            // storefront publishes — a padded name is fine, an over-long or control-carrying one is not. Every
            // internal key is far shorter than the cap, so the blanket rule needs no vocabulary exceptions.
            setting.RuleFor(s => s.Key)
                .Cascade(CascadeMode.Stop)
                .NotEmpty()
                .WithMessage("Setting key must not be empty.")
                .Must(key => key.Trim().Length <= StorefrontAboutProjection.MaxCustomFieldKeyLength)
                .WithMessage(
                    $"Setting key must be at most {StorefrontAboutProjection.MaxCustomFieldKeyLength} characters after trimming.")
                .Must(key => key.Length <= _maxRawSettingKeyLength)
                .WithMessage($"Setting key must be at most {_maxRawSettingKeyLength} characters, including surrounding spaces.")
                .Must(key => !HasControlCharacter(key))
                .WithMessage("Setting key must not contain control characters.");
            setting.RuleFor(s => s.Value)
                .NotEmpty()
                .Must(IsValidJson)
                .WithMessage("Setting value must be a valid JSON document.");

            // W6-8: the structured contact block is published verbatim on the public storefront, so a
            // hand-written API call must not be able to publish an unusable link or an unbounded list.
            setting.RuleFor(s => s.Value)
                .Must(v => ReadSupportAccounts(v).Count <= StorefrontAboutProjection.MaxSupportAccounts)
                .WithMessage($"support_telegram_accounts may contain at most {StorefrontAboutProjection.MaxSupportAccounts} accounts.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.SupportTelegramAccountsKey));

            setting.RuleFor(s => s.Value)
                .Must(HasOnlyValidSupportHandles)
                .WithMessage("Every support account must carry a usable Telegram username.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.SupportTelegramAccountsKey));

            setting.RuleFor(s => s.Value)
                .Must(v => DisplayValue(v).Contains('@'))
                .WithMessage("support_email must contain '@'.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.SupportEmailKey));

            setting.RuleFor(s => s.Value)
                .Must(v => DisplayValue(v).StartsWith("https://", StringComparison.Ordinal))
                .WithMessage("website must be an absolute https:// URL.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.WebsiteKey));

            setting.RuleFor(s => s.Value)
                .Must(v => StorefrontAboutProjection.NormalizeAccountHandle(DisplayValue(v)) is not null)
                .WithMessage("telegram_channel must be a valid Telegram handle.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.TelegramChannelKey));

            // W7-1: the five multi-value channels ride on the same key/value table as JSON string arrays.
            // A non-array document, a non-string entry and a sixth entry are rejected outright — the write path
            // never silently truncates, because the merchant would never learn that a value was dropped.
            setting.RuleFor(s => s.Value)
                .Must(IsStringArrayDocument)
                .WithMessage(s => $"{s.Key} must be a JSON array of strings.")
                .When(s => ContactChannelOfKey(s.Key) is not null);

            setting.RuleFor(s => s.Value)
                .Must(IsWithinContactListCap)
                .WithMessage(s => $"{s.Key} may contain at most {StorefrontAboutProjection.MaxContactListItems} entries.")
                .When(s => ContactChannelOfKey(s.Key) is not null);

            setting.RuleFor(s => s.Value)
                .Must(v => HasOnlyPublishableEntries(v, StorefrontContactChannel.Phone))
                .WithMessage($"support_phones entries must be at most {StorefrontAboutProjection.MaxSupportPhoneLength} characters each.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.SupportPhonesKey));

            setting.RuleFor(s => s.Value)
                .Must(v => HasOnlyPublishableEntries(v, StorefrontContactChannel.Email))
                .WithMessage(
                    $"support_emails entries must contain '@' and be at most {StorefrontAboutProjection.MaxSupportEmailLength} characters each.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.SupportEmailsKey));

            setting.RuleFor(s => s.Value)
                .Must(v => HasOnlyPublishableEntries(v, StorefrontContactChannel.TelegramChannel))
                .WithMessage("telegram_channels entries must be valid Telegram handles.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.TelegramChannelsKey));

            setting.RuleFor(s => s.Value)
                .Must(v => HasOnlyPublishableEntries(v, StorefrontContactChannel.Instagram))
                .WithMessage($"instagram_profiles entries must be at most {StorefrontAboutProjection.MaxInstagramLength} characters each.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.InstagramProfilesKey));

            setting.RuleFor(s => s.Value)
                .Must(v => HasOnlyPublishableEntries(v, StorefrontContactChannel.Website))
                .WithMessage(
                    $"websites entries must be absolute https:// URLs of at most {StorefrontAboutProjection.MaxWebsiteLength} characters.")
                .When(s => IsKey(s.Key, StorefrontAboutProjection.WebsitesKey));
        });
        RuleFor(x => x.Settings)
            // The storefront trims before publishing, so a name that collapses after trimming is a duplicate:
            // " Warranty " and "Warranty" are one field to the buyer, and silently dropping one of them would
            // leave the merchant believing two fields were saved. Comparison stays Ordinal on the trimmed names.
            .Must(list => list.Select(s => s.Key?.Trim()).Distinct(StringComparer.Ordinal).Count() == list.Count)
            .WithMessage("Setting keys must be unique.")
            .When(x => x.Settings is not null);
    }

    private static bool IsKey(string rawKey, string expected) =>
        string.Equals(rawKey.Trim(), expected, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The C0 controls and DEL — exactly the characters the storefront projection refuses to publish in a field
    /// name, so a name the buyer would never see cannot be stored either.
    /// </summary>
    private static bool HasControlCharacter(string key) =>
        key.Any(character => character < ' ' || character == '\u007F');

    /// <summary>Unwraps the <c>jsonb</c> string form so the value is compared as the merchant wrote it.</summary>
    private static string DisplayValue(string value) =>
        StorefrontAboutProjection.ParseSettingDisplayValue(value).Trim();

    private static bool HasOnlyValidSupportHandles(string value) =>
        ReadSupportAccounts(value)
            .All(account => StorefrontAboutProjection.NormalizeAccountHandle(account.Username) is not null);

    /// <summary>
    /// Maps one of the W7-1 list keys to its channel, or <c>null</c> when the key is not a contact list. The key
    /// is trimmed and lower-cased first, exactly like the storefront projection does.
    /// </summary>
    private static StorefrontContactChannel? ContactChannelOfKey(string rawKey) =>
        rawKey.Trim().ToLowerInvariant() switch
        {
            StorefrontAboutProjection.SupportPhonesKey => StorefrontContactChannel.Phone,
            StorefrontAboutProjection.SupportEmailsKey => StorefrontContactChannel.Email,
            StorefrontAboutProjection.TelegramChannelsKey => StorefrontContactChannel.TelegramChannel,
            StorefrontAboutProjection.InstagramProfilesKey => StorefrontContactChannel.Instagram,
            StorefrontAboutProjection.WebsitesKey => StorefrontContactChannel.Website,
            _ => null,
        };

    /// <summary>
    /// A contact list is either an empty document (which clears the channel) or a JSON array whose every element
    /// is a string. A bare scalar or an object — including one stored as a JSON string — is rejected rather than
    /// coerced into a one-item list.
    /// </summary>
    private static bool IsStringArrayDocument(string value) =>
        DisplayValue(value).Length == 0 || TryReadContactList(value, out _);

    private static bool IsWithinContactListCap(string value) =>
        CountContactEntries(value) <= StorefrontAboutProjection.MaxContactListItems;

    /// <summary>
    /// Every non-blank entry must survive the projection's per-channel rules, so a value the buyer would never
    /// see cannot be stored either. Blank rows are allowed: the panel keeps a fresh row visible and the
    /// projection drops it.
    /// </summary>
    private static bool HasOnlyPublishableEntries(string value, StorefrontContactChannel channel) =>
        TryReadContactList(value, out var entries) &&
        entries.All(entry => string.IsNullOrWhiteSpace(entry) ||
            StorefrontAboutProjection.NormalizeContactEntry(entry, channel) is not null);

    /// <summary>
    /// Reads a contact-list document as strings, without the projection's dedupe/cap, so the validator can
    /// reject the whole save instead of silently trimming it. An empty display yields an empty list; anything
    /// that is not an array of strings yields <c>false</c>.
    /// </summary>
    private static bool TryReadContactList(string value, out List<string> entries)
    {
        entries = [];
        var display = DisplayValue(value);
        if (display.Length == 0)
        {
            return true;
        }

        JsonDocument? document;
        try
        {
            document = JsonDocument.Parse(display);
        }
        catch (JsonException)
        {
            // The JSON-document rule already reports this.
            return false;
        }

        using (document)
        {
            if (document.RootElement.ValueKind != JsonValueKind.Array)
            {
                return false;
            }

            entries = new List<string>();
            foreach (var entry in document.RootElement.EnumerateArray())
            {
                if (entry.ValueKind != JsonValueKind.String)
                {
                    entries.Clear();
                    return false;
                }

                entries.Add(entry.GetString() ?? string.Empty);
            }

            return true;
        }
    }

    /// <summary>Number of raw array elements, so a sixth empty row still counts as an over-cap list.</summary>
    private static int CountContactEntries(string value)
    {
        var display = DisplayValue(value);
        if (display.Length == 0)
        {
            return 0;
        }

        JsonDocument? document;
        try
        {
            document = JsonDocument.Parse(display);
        }
        catch (JsonException)
        {
            return 0;
        }

        using (document)
        {
            return document.RootElement.ValueKind == JsonValueKind.Array
                ? document.RootElement.GetArrayLength()
                : 0;
        }
    }

    /// <summary>
    /// Reads the raw account entries — before the projection's dedupe/cap — so the validator can reject the
    /// whole save instead of silently trimming it. Lifetimes are local: only the strings leave the document.
    /// </summary>
    private static List<(string? Label, string? Username)> ReadSupportAccounts(string value)
    {
        var display = DisplayValue(value);
        var accounts = new List<(string? Label, string? Username)>();

        if (display.Length == 0)
        {
            return accounts;
        }

        JsonDocument? document;
        try
        {
            document = JsonDocument.Parse(display);
        }
        catch (JsonException)
        {
            // The JSON-document rule already reports this; an unusable array is simply empty here.
            return accounts;
        }

        using (document)
        {
            if (document.RootElement.ValueKind != JsonValueKind.Array)
            {
                return accounts;
            }

            foreach (var entry in document.RootElement.EnumerateArray())
            {
                var isObject = entry.ValueKind == JsonValueKind.Object;
                accounts.Add((
                    isObject && entry.TryGetProperty("label", out var label) && label.ValueKind == JsonValueKind.String
                        ? label.GetString()
                        : null,
                    isObject && entry.TryGetProperty("username", out var username) && username.ValueKind == JsonValueKind.String
                        ? username.GetString()
                        : null));
            }
        }

        return accounts;
    }

    private static bool IsValidJson(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return false;
        }

        try
        {
            using var _ = JsonDocument.Parse(value);
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}

/// <summary>
/// Rules shared by <see cref="CreateProductRequestValidator"/> and
/// <see cref="UpdateProductRequestValidator"/> that FluentValidation cannot express as a single
/// collection rule on one member.
/// </summary>
internal static class ProductSpecificationRules
{
    /// <summary>
    /// True when no two rows name the same specification after trimming, compared
    /// case-insensitively (contract §2.4). A <c>null</c> sheet is valid — "absent" is not a duplicate.
    /// </summary>
    internal static bool HasUniqueKeys(IReadOnlyList<ProductSpecificationDto>? specifications)
    {
        if (specifications is null)
        {
            return true;
        }

        // A `null` row is reported by the row-level rule; it must not be dereferenced here (that would
        // turn the 400 into a 500) and it must not count towards uniqueness either.
        var keys = specifications
            .Where(row => row is not null)
            .Select(row => row.Key?.Trim() ?? string.Empty)
            .ToList();

        return keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() == keys.Count;
    }
}

// ---------------------------------------------------------------------------
// Product variants — v0.7.0 §3.1. Shape only; the domain guards (100-variant cap, 5-option cap,
// duplicate option names/combinations, sku_taken, last_active_variant, digital exclusion) live in
// ProductVariantService and surface as their own 409/422 codes, never as validation_failed.
// ---------------------------------------------------------------------------

/// <summary>Shape rules for <see cref="UpsertProductVariantRequest"/> (create and update share the upsert body).</summary>
public sealed class UpsertProductVariantRequestValidator : AbstractValidator<UpsertProductVariantRequest>
{
    public UpsertProductVariantRequestValidator()
    {
        RuleFor(x => x.Price)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("Price must not be negative.")
            .When(x => x.Price.HasValue);
        RuleFor(x => x.Stock)
            .GreaterThanOrEqualTo(0)
            .WithMessage("Stock must not be negative.");
        RuleFor(x => x.Label)
            .Must(label => label is null || label.Trim().Length <= 120)
            .WithMessage("Label must be at most 120 characters after trimming.")
            .When(x => x.Label is not null);
        // A blank SKU is a silent clear on the upsert (no ClearSku escape hatch in §3.1), so only the
        // trimmed length is bounded here.
        RuleFor(x => x.Sku)
            .Must(sku => sku is null || sku.Trim().Length <= 64)
            .WithMessage("Sku must be at most 64 characters after trimming.")
            .When(x => x.Sku is not null);
        RuleFor(x => x.CompareAtPrice)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("CompareAtPrice must not be negative.")
            .When(x => x.CompareAtPrice.HasValue);
        RuleFor(x => x.CompareAtPrice)
            .Must(compareAtPrice => compareAtPrice is null)
            .WithMessage("Send either compareAtPrice or clearCompareAtPrice, not both.")
            .When(x => x.ClearCompareAtPrice == true);
        RuleFor(x => x.CostPrice)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("CostPrice must not be negative.")
            .When(x => x.CostPrice.HasValue);
        RuleFor(x => x.CostPrice)
            .Must(costPrice => costPrice is null)
            .WithMessage("Send either costPrice or clearCostPrice, not both.")
            .When(x => x.ClearCostPrice == true);
        RuleFor(x => x.SortOrder)
            .GreaterThanOrEqualTo(0)
            .WithMessage("SortOrder must not be negative.")
            .When(x => x.SortOrder.HasValue);
        RuleFor(x => x.ImageId)
            .Must(imageId => imageId is null)
            .WithMessage("Send either imageId or clearImage, not both.")
            .When(x => x.ClearImage == true);

        // Contract §2.4 discipline applied to options: a present-but-null row is a 400, never a 500.
        RuleFor(x => x.Options)
            .Cascade(CascadeMode.Stop)
            .Must(options => options is null || options.All(row => row is not null))
            .WithMessage("Each option row is required.")
            .WithName("options")
            .When(x => x.Options is not null);

        RuleForEach(x => x.Options)
            .ChildRules(row =>
            {
                row.RuleFor(option => option.Name)
                    .MaximumLength(120)
                    .WithMessage("Option name must be at most 120 characters.");
                row.RuleFor(option => option.Value)
                    .MaximumLength(200)
                    .WithMessage("Option value must be at most 200 characters.");
                row.RuleFor(option => option.AttributeCode).MaximumLength(64);
                row.RuleFor(option => option.OptionValueCode).MaximumLength(64);
                row.RuleFor(option => option.OptionCode).MaximumLength(64);
                row.RuleFor(option => option.UnitCode).MaximumLength(32);
                row.RuleFor(option => option.SortOrder)
                    .GreaterThanOrEqualTo(0)
                    .When(option => option.SortOrder.HasValue);
            });

        // v0.10.0 §3.3: in strict presetAxes mode the server defaults name/value from the axis
        // TitleFa / option LabelFa, so the free-form "must not be blank" rule only applies otherwise.
        When(
            x => x.Options is not null && x.PresetAxes != true,
            () =>
            {
                RuleForEach(x => x.Options)
                    .ChildRules(row =>
                    {
                        row.RuleFor(option => option.Name)
                            .NotEmpty()
                            .WithMessage("Option name is required.");
                        row.RuleFor(option => option.Value)
                            .NotEmpty()
                            .WithMessage("Option value is required.");
                    });
            });
    }
}

/// <summary>Shape rules for <see cref="ReorderProductVariantsRequest"/>.</summary>
public sealed class ReorderProductVariantsRequestValidator : AbstractValidator<ReorderProductVariantsRequest>
{
    public ReorderProductVariantsRequestValidator()
    {
        RuleFor(x => x.VariantIds)
            .NotNull()
            .WithMessage("VariantIds is required.");
        RuleFor(x => x.VariantIds)
            .Must(ids => ids is null || ids.All(id => id != Guid.Empty))
            .WithMessage("VariantIds must not contain empty identifiers.")
            .When(x => x.VariantIds is not null);
    }
}

/// <summary>Shape rules for <see cref="BulkCreateVariantsRequest"/>.</summary>
public sealed class BulkCreateVariantsRequestValidator : AbstractValidator<BulkCreateVariantsRequest>
{
    public BulkCreateVariantsRequestValidator()
    {
        RuleFor(x => x.Variants)
            .NotNull()
            .WithMessage("Variants is required.");
        RuleFor(x => x.Variants)
            .Must(items => items is not null && items.Count > 0)
            .WithMessage("At least one variant is required.");
        RuleFor(x => x.Variants)
            .Must(items => items is null || items.Count <= 100)
            .WithMessage("A bulk create may contain at most 100 variants.");
        RuleForEach(x => x.Variants)
            .SetValidator(new CreateProductVariantRequestValidator(presetAxes: true))
            .When(x => x.Variants is not null && x.PresetAxes == true);
        RuleForEach(x => x.Variants)
            .SetValidator(new CreateProductVariantRequestValidator())
            .When(x => x.Variants is not null && x.PresetAxes != true);
    }
}

/// <summary>Shape rules for one row of <see cref="BulkCreateVariantsRequest"/>.</summary>
public sealed class CreateProductVariantRequestValidator : AbstractValidator<CreateProductVariantRequest>
{
    public CreateProductVariantRequestValidator(bool presetAxes = false)
    {
        RuleFor(x => x.Label)
            .Must(label => label is null || label.Trim().Length <= 120)
            .WithMessage("Label must be at most 120 characters after trimming.")
            .When(x => x.Label is not null);
        RuleFor(x => x.Sku)
            .Must(sku => sku is null || sku.Trim().Length <= 64)
            .WithMessage("Sku must be at most 64 characters after trimming.")
            .When(x => x.Sku is not null);
        RuleFor(x => x.Price)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("Price must not be negative.")
            .When(x => x.Price.HasValue);
        RuleFor(x => x.Stock)
            .GreaterThanOrEqualTo(0)
            .WithMessage("Stock must not be negative.");
        RuleFor(x => x.CompareAtPrice)
            .GreaterThanOrEqualTo(0m)
            .WithMessage("CompareAtPrice must not be negative.")
            .When(x => x.CompareAtPrice.HasValue);
        RuleFor(x => x.CompareAtPrice)
            .Must((dto, compareAtPrice) => compareAtPrice is null)
            .WithMessage("Send either compareAtPrice or clearCompareAtPrice, not both.")
            .When(x => x.CompareAtPrice.HasValue);
        RuleForEach(x => x.Options)
            .SetValidator(new BulkVariantOptionDtoValidator())
            .When(x => x.Options is not null);
        // v0.10.0 §3.3: presetAxes (request-level or item-level) lets the server default
        // name/value from the axis TitleFa / option LabelFa; free-form keeps the required fields.
        When(
            x => x.Options is not null && !presetAxes && x.PresetAxes != true,
            () =>
            {
                RuleForEach(x => x.Options)
                    .ChildRules(row =>
                    {
                        row.RuleFor(option => option.Name)
                            .NotEmpty()
                            .WithMessage("Option name is required.");
                        row.RuleFor(option => option.Value)
                            .NotEmpty()
                            .WithMessage("Option value is required.");
                    });
            });
    }
}

/// <summary>Shape rules for one option row of <see cref="CreateProductVariantRequest"/>.</summary>
public sealed class BulkVariantOptionDtoValidator : AbstractValidator<BulkVariantOptionDto>
{
    public BulkVariantOptionDtoValidator()
    {
        RuleFor(x => x.Name)
            .Must(name => name is null || name.Trim().Length <= 100)
            .WithMessage("Option name must be at most 100 characters after trimming.")
            .When(x => x.Name is not null);
        RuleFor(x => x.Value)
            .Must(value => value is null || value.Trim().Length <= 100)
            .WithMessage("Option value must be at most 100 characters after trimming.")
            .When(x => x.Value is not null);
        RuleFor(x => x.OptionCode).MaximumLength(64);
        RuleFor(x => x.AttributeCode).MaximumLength(64);
        RuleFor(x => x.OptionValueCode).MaximumLength(64);
        RuleFor(x => x.UnitCode).MaximumLength(32);
    }
}

/// <summary>
/// Shared shape validation for <c>structuredAttributeValues</c> arrays on product create/patch
/// (v0.10.0 §3.1). A null row is a well-formed 400 under the indexed key, never a 500; semantic
/// rules (leaf membership, data types, required attributes) belong to <c>ProductAttributeValueService</c>.
/// </summary>
internal static class StructuredValueShapeValidation
{
    public static void ValidateRows<T>(
        IReadOnlyList<StructuredAttributeValueInputDto>? rows,
        ValidationContext<T> context)
    {
        if (rows is null)
        {
            return;
        }

        for (var index = 0; index < rows.Count; index++)
        {
            var row = rows[index];
            if (row is null)
            {
                context.AddFailure(
                    $"structuredAttributeValues[{index}]",
                    "Every structured value row is required.");
                continue;
            }

            var code = row.AttributeCode;
            if (string.IsNullOrWhiteSpace(code))
            {
                context.AddFailure(
                    $"structuredAttributeValues[{index}].attributeCode",
                    "AttributeCode is required.");
            }
            else if (code.Trim().Length > 64)
            {
                context.AddFailure(
                    $"structuredAttributeValues[{index}].attributeCode",
                    "AttributeCode must be at most 64 characters.");
            }

            if (row.OptionCode is not null && row.OptionCode.Trim().Length > 64)
            {
                context.AddFailure(
                    $"structuredAttributeValues[{index}].optionCode",
                    "OptionCode must be at most 64 characters.");
            }

            if (row.TextValue is not null && row.TextValue.Trim().Length > 4000)
            {
                context.AddFailure(
                    $"structuredAttributeValues[{index}].textValue",
                    "TextValue must be at most 4000 characters.");
            }
        }
    }
}
