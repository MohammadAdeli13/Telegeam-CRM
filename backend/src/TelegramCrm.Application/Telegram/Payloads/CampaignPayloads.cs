using System.Text.Json;
using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Telegram.Payloads;

/// <summary>
/// Everything the campaign feature puts on the wire to a buyer's chat: the two <c>callback_data</c> prefixes and the
/// inline keyboard JSON (v0.6.0-contract §5.5, §5.7).
/// </summary>
/// <remarks>
/// <para>
/// The callback payload is <c>co:{tenantId:N}</c> for «stop sending me ads» and <c>co1:{tenantId:N}</c> for «start
/// again». The tenant id is inside the payload because the webhook has no tenant context when a button is pressed: the
/// callback must be self-describing, and the handler resolves the shop from this id alone (never from
/// <c>From.Id</c>, which says nothing about which shop the buyer meant).
/// </para>
/// <para>
/// The two prefixes are checked longest-first in <see cref="TryParse"/>: <c>co1:</c> is not a special case of
/// <c>co:</c>, and parsing <c>co1:…</c> as <c>co:</c> would give a tenant id of <c>1:…</c> and silently do nothing.
/// </para>
/// </remarks>
public static class CampaignPayloads
{
    /// <summary>Prefix of the «stop» button; the rest of the payload is the tenant id in <c>N</c> format.</summary>
    public const string OptOutPrefix = "co:";

    /// <summary>Prefix of the «start again» button.</summary>
    public const string ResubscribePrefix = "co1:";

    /// <summary>Length of <see cref="Guid"/> <c>N</c> format — the only accepted tail of either prefix.</summary>
    private const int _tenantIdLength = 32;

    /// <summary>Buyer-facing «stop sending me ads» label (Persian shell, per the request document).</summary>
    public const string OptOutButtonFa = "🔕 عدم دریافت پیام‌های تبلیغاتی";

    /// <summary>Buyer-facing «stop» label in the English shell.</summary>
    public const string OptOutButtonEn = "🔕 Stop promotional messages";

    /// <summary>Buyer-facing «start again» label.</summary>
    public const string ResubscribeButtonFa = "🔔 دریافت مجدد پیام‌های تبلیغاتی";

    /// <summary>Buyer-facing «start again» label in the English shell.</summary>
    public const string ResubscribeButtonEn = "🔔 Resume promotional messages";

    /// <summary><c>callback_data</c> of the opt-out button for one shop.</summary>
    public static string OptOutCallbackData(Guid tenantId) => OptOutPrefix + tenantId.ToString("N");

    /// <summary><c>callback_data</c> of the re-subscribe button for one shop.</summary>
    public static string ResubscribeCallbackData(Guid tenantId) => ResubscribePrefix + tenantId.ToString("N");

    /// <summary>
    /// Parses a <c>callback_data</c> payload. Unknown prefixes, wrong lengths and non-GUID tails are <c>false</c> — the
    /// webhook answers those silently (reattaching the button would invite a bot to brute-force the shop list).
    /// </summary>
    public static bool TryParse(string? callbackData, out Guid tenantId, out bool resubscribe)
    {
        tenantId = Guid.Empty;
        resubscribe = false;

        if (string.IsNullOrEmpty(callbackData))
        {
            return false;
        }

        string tail;
        if (callbackData.StartsWith(ResubscribePrefix, StringComparison.Ordinal))
        {
            resubscribe = true;
            tail = callbackData[ResubscribePrefix.Length..];
        }
        else if (callbackData.StartsWith(OptOutPrefix, StringComparison.Ordinal))
        {
            tail = callbackData[OptOutPrefix.Length..];
        }
        else
        {
            return false;
        }

        if (tail.Length != _tenantIdLength)
        {
            return false;
        }

        return Guid.TryParseExact(tail, "N", out tenantId);
    }

    /// <summary>
    /// Builds the inline keyboard of a campaign message: one optional link row on top of the mandatory action row.
    /// </summary>
    /// <param name="ctaText">Label of the optional link button; ignored when <paramref name="ctaUrl"/> is null.</param>
    /// <param name="ctaUrl">Absolute Mini App URL from <c>MiniAppLinkBuilder</c>, never a hand-built <c>t.me/</c> link.</param>
    /// <param name="actionText">Label of the opt-out or re-subscribe button.</param>
    /// <param name="actionCallbackData">Payload from <see cref="OptOutCallbackData"/> or <see cref="ResubscribeCallbackData"/>.</param>
    public static string BuildKeyboard(string? ctaText, string? ctaUrl, string actionText, string actionCallbackData)
    {
        var rows = new List<IReadOnlyList<object>>(2);

        if (!string.IsNullOrWhiteSpace(ctaUrl) && !string.IsNullOrWhiteSpace(ctaText))
        {
            rows.Add(new object[] { new UrlButton(ctaText, ctaUrl) });
        }

        rows.Add(new object[] { new CallbackButton(actionText, actionCallbackData) });

        return JsonSerializer.Serialize(new InlineKeyboardEnvelope(rows));
    }

    /// <summary>
    /// Replaces the whole keyboard after a button press by the single opposite action, so a buyer can undo an accidental
    /// tap without asking the merchant and without the old CTA row lingering as if nothing happened.
    /// </summary>
    public static string BuildActionOnlyKeyboard(Guid tenantId, bool nowOptedOut, bool persian)
    {
        var text = nowOptedOut
            ? (persian ? ResubscribeButtonFa : ResubscribeButtonEn)
            : (persian ? OptOutButtonFa : OptOutButtonEn);

        var data = nowOptedOut ? ResubscribeCallbackData(tenantId) : OptOutCallbackData(tenantId);

        return BuildKeyboard(null, null, text, data);
    }

    private sealed record InlineKeyboardEnvelope(
        [property: JsonPropertyName("inline_keyboard")] IReadOnlyList<IReadOnlyList<object>> InlineKeyboard);

    private sealed record UrlButton(
        [property: JsonPropertyName("text")] string Text,
        [property: JsonPropertyName("url")] string Url);

    private sealed record CallbackButton(
        [property: JsonPropertyName("text")] string Text,
        [property: JsonPropertyName("callback_data")] string CallbackData);
}
