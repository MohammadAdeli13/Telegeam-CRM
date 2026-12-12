using System.Text.Json;

namespace TelegramCrm.Application.Features;

/// <summary>
/// Stable wire keys of the tenant-level feature flags (v0.4.0-contract §2.1). These strings are part of the
/// public contract: they appear in <c>GET/PUT /api/v1/merchant/features</c> and must never be renamed.
/// </summary>
public static class FeatureFlagKeys
{
    /// <summary>Merchant «quick table» order console (v0.4.0 lane B1/B4).</summary>
    public const string OrdersQuickTable = "orders.quickTable";

    /// <summary>All-or-nothing bulk status transitions.</summary>
    public const string OrdersBulkAtomic = "orders.bulkAtomic";

    /// <summary>Bulk carrier/tracking import from CSV/XLSX.</summary>
    public const string OrdersTrackingImport = "orders.trackingImport";

    /// <summary>Channel ingestion of Telegram channel posts (lane B2).</summary>
    public const string ChannelIngestion = "channel.ingestion";

    /// <summary>Publishing products/orders to the shop's channel (lane B3).</summary>
    public const string ChannelPublishing = "channel.publishing";

    /// <summary>Keeping published captions in sync with catalog edits (lane B3).</summary>
    public const string ChannelCaptionSync = "channel.captionSync";

    /// <summary>Every known key, in contract order.</summary>
    public static IReadOnlyList<string> All { get; } = new[]
    {
        OrdersQuickTable,
        OrdersBulkAtomic,
        OrdersTrackingImport,
        ChannelIngestion,
        ChannelPublishing,
        ChannelCaptionSync,
    };
}

/// <summary>
/// Immutable, tenant-scoped view over the <c>Tenants.FeatureFlags</c> JSON object (v0.4.0-contract §2.1).
/// </summary>
/// <remarks>
/// <para>
/// Every flag is <c>true</c> by default for a shop (v0.5.0): new tenants seed <see cref="Default"/> explicitly and
/// the 0.5.0 migration backfills existing rows. What is still parsed leniently is a *stored* row: an empty object,
/// an unknown key, a non-boolean member and malformed JSON all read as «off» (<see cref="None"/>), so a corrupted
/// row can never silently switch a feature on. The kill switch overlay also reads as all-off.
/// </para>
/// <para>
/// The dependency matrix is declared once, here, and is the only place that knows which flag implies which.
/// It is used by the write path to refuse an unreachable combination
/// (<c>channel.captionSync</c> without <c>channel.publishing</c>, …) and by the read path to explain it.
/// </para>
/// </remarks>
public sealed record TenantFeatureFlags
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly Dictionary<string, bool> _values;

    private TenantFeatureFlags(Dictionary<string, bool> values) => _values = values;

    /// <summary>All-off flags. Also what a malformed or absent stored value degrades to.</summary>
    public static TenantFeatureFlags None { get; } = new(new Dictionary<string, bool>(StringComparer.Ordinal));

    /// <summary>
    /// All-on flags — the v0.5.0 default for every shop (new rows, and existing rows via the 0.5.0 backfill).
    /// </summary>
    /// <remarks>
    /// Only ever used as a *seed*: it is written into <c>Tenants.FeatureFlags</c> at creation time and used as the
    /// column default. It is deliberately not what a missing or corrupted stored value reads as — that stays
    /// <see cref="None"/>, so a bad row can never silently switch a feature on.
    /// </remarks>
    public static TenantFeatureFlags Default { get; } = new(
        FeatureFlagKeys.All.ToDictionary(key => key, _ => true, StringComparer.Ordinal));

    /// <summary>
    /// The all-on JSON object, produced from <see cref="Default"/>. Used as the <c>Tenants.FeatureFlags</c>
    /// column default and by every tenant-creation path, so the seed is declared in exactly one place.
    /// </summary>
    public static string DefaultJson => Default.ToJson();

    /// <summary>
    /// Which flag requires which. <c>Requires</c> is the guard the write path enforces; <c>Enables</c> is the
    /// inverse, kept alongside so the API can explain a dependency in either direction without a second table.
    /// </summary>
    public static IReadOnlyDictionary<string, (string[] Requires, string[] Enables)> Dependencies { get; } =
        new Dictionary<string, (string[] Requires, string[] Enables)>(StringComparer.Ordinal)
        {
            [FeatureFlagKeys.OrdersQuickTable] = (Array.Empty<string>(), Array.Empty<string>()),
            [FeatureFlagKeys.OrdersBulkAtomic] = (Array.Empty<string>(), Array.Empty<string>()),
            [FeatureFlagKeys.OrdersTrackingImport] = (Array.Empty<string>(), Array.Empty<string>()),
            [FeatureFlagKeys.ChannelIngestion] = (
                Array.Empty<string>(),
                new[] { FeatureFlagKeys.ChannelPublishing }),
            [FeatureFlagKeys.ChannelPublishing] = (
                new[] { FeatureFlagKeys.ChannelIngestion },
                new[] { FeatureFlagKeys.ChannelCaptionSync }),
            [FeatureFlagKeys.ChannelCaptionSync] = (
                new[] { FeatureFlagKeys.ChannelPublishing },
                Array.Empty<string>()),
        };

    /// <summary>True when <paramref name="key"/> is one of the contract's flag keys.</summary>
    public static bool IsKnownKey(string? key) =>
        key is not null && FeatureFlagKeys.All.Contains(key, StringComparer.Ordinal);

    /// <summary>Reads one flag; unknown keys and unknown stored members are simply off.</summary>
    public bool IsEnabled(string? key) =>
        key is not null && _values.TryGetValue(key, out var enabled) && enabled;

    /// <summary>Returns a copy with <paramref name="key"/> set to <paramref name="enabled"/>.</summary>
    public TenantFeatureFlags With(string key, bool enabled)
    {
        var copy = new Dictionary<string, bool>(_values, StringComparer.Ordinal) { [key] = enabled };
        return new TenantFeatureFlags(copy);
    }

    /// <summary>
    /// The complete, contract-shaped map: every known key is present, so the client never has to guess a default.
    /// </summary>
    public IReadOnlyDictionary<string, bool> ToDictionary()
    {
        var map = new Dictionary<string, bool>(StringComparer.Ordinal);
        foreach (var key in FeatureFlagKeys.All)
        {
            map[key] = IsEnabled(key);
        }

        return map;
    }

    /// <summary>The JSON object persisted in <c>Tenants.FeatureFlags</c>.</summary>
    public string ToJson() => JsonSerializer.Serialize(ToDictionary(), _json);

    /// <summary>
    /// Parses stored JSON. Unknown keys are ignored (forward compatibility), non-boolean members are ignored,
    /// and anything unparseable is <see cref="None"/> — this method never throws on a bad row.
    /// </summary>
    public static TenantFeatureFlags FromJson(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return None;
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
            {
                return None;
            }

            var values = new Dictionary<string, bool>(StringComparer.Ordinal);
            foreach (var property in document.RootElement.EnumerateObject())
            {
                if (!IsKnownKey(property.Name))
                {
                    continue;
                }

                if (property.Value.ValueKind is JsonValueKind.True or JsonValueKind.False)
                {
                    values[property.Name] = property.Value.GetBoolean();
                }
            }

            return new TenantFeatureFlags(values);
        }
        catch (JsonException)
        {
            return None;
        }
    }
}
