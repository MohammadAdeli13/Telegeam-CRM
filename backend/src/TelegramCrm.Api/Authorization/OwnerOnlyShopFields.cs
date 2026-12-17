using System.Text.Json;

namespace TelegramCrm.Api.Authorization;

/// <summary>Which mixed legacy endpoint's payload is being inspected.</summary>
public enum OwnerOnlyPayloadKind
{
    /// <summary><c>PATCH /api/v1/merchant/shop/</c> — <c>UpdateMerchantShopRequest</c>.</summary>
    ShopPatch,

    /// <summary><c>PUT /api/v1/merchant/settings/</c> — <c>UpdateSettingsRequest</c> (key/value pairs).</summary>
    SettingsReplace,
}

/// <summary>
/// The owner-only field set of the two mixed routes of contract §2.3 rows 3–5, as one named list that the field guard
/// enforces and that the §8/N18 test can assert against without restating it.
/// </summary>
/// <remarks>
/// <para>
/// Why a JSON-presence scan instead of a DTO flag: the presence that matters is <em>"the member sent this property"</em>,
/// not "the value is non-null after deserialization", and both request records are positional records with nullable
/// members that cannot tell <c>absent</c> from <c>null</c>. The two records live in
/// <c>TelegramCrm.Application.Merchant</c> (outside this lane's scope) and are published in <c>contracts/openapi.json</c>,
/// so a nullable-with-flag rewrite would touch a public contract to answer a question the raw body already answers.
/// Reading the body once, before the delegate runs, is the least invasive mechanism: no DTO change, no contract change,
/// and the check sees exactly the keys the client wrote.
/// </para>
/// <para>
/// Derived from §2.3, not invented: row 3 (payment settings incl. bank card number), row 4 (Telegram channel settings)
/// and row 5 (shop identity: name, slug). Currency is row 2. Slug has no field on the current PATCH body — there is no
/// slug-change route in the 105-operation inventory — so the identity entries below are <c>name</c> plus the settings
/// keys that would carry identity if a shop-settings document ever holds one.
/// </para>
/// </remarks>
public static class OwnerOnlyShopFields
{
    /// <summary>Owner-only JSON properties of <c>PATCH /api/v1/merchant/shop/</c> (§2.3 rows 2, 3, 4, 5).</summary>
    public static readonly IReadOnlyList<string> ShopPatch =
    [
        "name",                 // row 5 — shop identity
        "currency",             // row 2 — currency change
        "cardNumber",           // row 3 — where the money lands
        "cardHolderName",       // row 3
        "bankName",             // row 3
        "enableCardToCard",     // row 3 — payment method
        "enablePayOnDelivery",  // row 3 — payment method
        "telegramChannel",      // row 4 — the channel link
    ];

    /// <summary>Owner-only <c>key</c> values of <c>PUT /api/v1/merchant/settings/</c> (§2.3 rows 2, 3, 4, 5).</summary>
    public static readonly IReadOnlyList<string> SettingsKeys =
    [
        "card_number",
        "card_holder_name",
        "bank_name",
        "payment_method",
        "enable_card_to_card",
        "enable_pay_on_delivery",
        "telegram_channel",
        "telegram_channels",
        "shop_name",
        "shop_slug",
        "currency",
    ];

    /// <summary>
    /// Key prefixes that are owner-only whatever the suffix: the two families §2.3 names (money and channel), so a
    /// payment key added by a later release is covered without editing this file.
    /// </summary>
    public static readonly IReadOnlyList<string> SettingsKeyPrefixes = ["payment_", "card_", "bank_", "telegram_"];

    /// <summary>
    /// True when the request body carries at least one owner-only member. Never throws: a body this method cannot parse
    /// is not a field-level violation, and the model binder owns the 400 for malformed JSON.
    /// </summary>
    public static bool ContainsOwnerOnlyMember(JsonElement root, OwnerOnlyPayloadKind kind)
    {
        return kind switch
        {
            OwnerOnlyPayloadKind.ShopPatch => ContainsShopPatchMember(root),
            OwnerOnlyPayloadKind.SettingsReplace => ContainsSettingsKey(root),
            _ => false,
        };
    }

    private static bool ContainsShopPatchMember(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object)
        {
            return false;
        }

        foreach (var property in root.EnumerateObject())
        {
            if (ShopPatch.Contains(property.Name, StringComparer.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static bool ContainsSettingsKey(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("settings", out var settings)
            || settings.ValueKind != JsonValueKind.Array)
        {
            return false;
        }

        foreach (var entry in settings.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object
                || !entry.TryGetProperty("key", out var key)
                || key.ValueKind != JsonValueKind.String)
            {
                continue;
            }

            var name = key.GetString();
            if (string.IsNullOrWhiteSpace(name))
            {
                continue;
            }

            if (SettingsKeys.Contains(name, StringComparer.OrdinalIgnoreCase)
                || SettingsKeyPrefixes.Any(prefix => name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))
            {
                return true;
            }
        }

        return false;
    }
}
