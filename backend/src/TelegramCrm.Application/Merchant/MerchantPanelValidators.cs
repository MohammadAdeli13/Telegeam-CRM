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

        RuleFor(x => x.PaymentExpiryMinutes)
            .InclusiveBetween(5, 10080)
            .WithMessage("PaymentExpiryMinutes must be between 5 minutes and 7 days (10080).")
            .When(x => x.PaymentExpiryMinutes.HasValue);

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
    }
}

/// <summary>Validates <c>POST /merchant/products</c>.</summary>
public sealed class CreateProductRequestValidator : AbstractValidator<CreateProductRequest>
{
    public CreateProductRequestValidator()
    {
        RuleFor(x => x.CategoryId).NotEmpty();
        RuleFor(x => x.Name).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Description).MaximumLength(4000);
        RuleFor(x => x.Price).GreaterThanOrEqualTo(0m);
        RuleFor(x => x.Stock).GreaterThanOrEqualTo(0);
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
    public UpdateSettingsRequestValidator()
    {
        RuleFor(x => x.Settings).NotNull();
        RuleForEach(x => x.Settings).ChildRules(setting =>
        {
            setting.RuleFor(s => s.Key).NotEmpty().MaximumLength(120);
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
        });
        RuleFor(x => x.Settings)
            .Must(list => list.Select(s => s.Key).Distinct(StringComparer.Ordinal).Count() == list.Count)
            .WithMessage("Setting keys must be unique.")
            .When(x => x.Settings is not null);
    }

    private static bool IsKey(string rawKey, string expected) =>
        string.Equals(rawKey.Trim(), expected, StringComparison.OrdinalIgnoreCase);

    /// <summary>Unwraps the <c>jsonb</c> string form so the value is compared as the merchant wrote it.</summary>
    private static string DisplayValue(string value) =>
        StorefrontAboutProjection.ParseSettingDisplayValue(value).Trim();

    private static bool HasOnlyValidSupportHandles(string value) =>
        ReadSupportAccounts(value)
            .All(account => StorefrontAboutProjection.NormalizeAccountHandle(account.Username) is not null);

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
