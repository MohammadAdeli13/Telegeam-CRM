using System.Text.Json;

namespace TelegramCrm.Application.Staff;

/// <summary>
/// The staff permission catalogue of v0.8.0-contract §2.1: exactly eleven codes, additive-only and deny-by-default.
/// A code that is not in <see cref="All"/> is ignored on read, which means denied — unknown input never widens access.
/// </summary>
public static class PermissionCatalog
{
    public const string ProductsRead = "products.read";
    public const string ProductsManage = "products.manage";
    public const string StockManage = "stock.manage";
    public const string OrdersRead = "orders.read";
    public const string OrdersManage = "orders.manage";
    public const string CustomersRead = "customers.read";
    public const string CustomersManage = "customers.manage";
    public const string DiscountsManage = "discounts.manage";
    public const string CampaignsManage = "campaigns.manage";
    public const string ChannelPost = "channel.post";
    public const string SettingsWrite = "settings.write";

    /// <summary>The whole catalogue, in the order the grant sheet renders it.</summary>
    public static readonly IReadOnlyList<string> All =
    [
        ProductsRead,
        ProductsManage,
        StockManage,
        OrdersRead,
        OrdersManage,
        CustomersRead,
        CustomersManage,
        DiscountsManage,
        CampaignsManage,
        ChannelPost,
        SettingsWrite,
    ];

    /// <summary>True when <paramref name="code"/> is one of the eleven catalogue codes (ordinal comparison).</summary>
    public static bool IsKnown(string code) => All.Contains(code, StringComparer.Ordinal);

    /// <summary>
    /// The effective set of a stored <c>jsonb</c> array: parsed once, filtered against the catalogue, duplicates
    /// removed and catalogue order preserved. Malformed content is read as the empty set — the same "denied" answer a
    /// malformed array gets in the authorization handler — never as an exception (§4.1).
    /// </summary>
    public static IReadOnlyList<string> FromJson(string? permissionsJson)
    {
        if (string.IsNullOrWhiteSpace(permissionsJson))
        {
            return Array.Empty<string>();
        }

        try
        {
            return Normalize(JsonSerializer.Deserialize<string[]>(permissionsJson));
        }
        catch (JsonException)
        {
            return Array.Empty<string>();
        }
        catch (NotSupportedException)
        {
            return Array.Empty<string>();
        }
    }

    /// <summary>Serializes a code array for <c>jsonb</c> storage; the input is already catalogue-filtered.</summary>
    public static string ToJson(IReadOnlyList<string> codes) => JsonSerializer.Serialize(codes);

    /// <summary>
    /// The effective permission set of a stored array: unknown codes dropped, duplicates removed, catalogue order
    /// preserved. A null or empty input normalizes to the empty set, i.e. no access at all.
    /// </summary>
    public static IReadOnlyList<string> Normalize(IEnumerable<string>? codes)
    {
        if (codes is null)
        {
            return Array.Empty<string>();
        }

        var granted = new HashSet<string>(codes, StringComparer.Ordinal);
        return All.Where(granted.Contains).ToArray();
    }
}
