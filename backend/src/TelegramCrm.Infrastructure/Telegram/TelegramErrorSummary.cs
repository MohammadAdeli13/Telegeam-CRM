using System.Text.RegularExpressions;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Turns a Bot API error description into a short, log-safe summary (v0.6.2 §1).
/// </summary>
/// <remarks>
/// Production showed only «telegram_bad_request» for a month of dropped reminders: the cause
/// (<c>BUTTON_URL_INVALID</c>) never reached a log because the raw exception was — correctly — never logged, since its
/// message can carry the request URL and therefore the bot token. This type keeps the useful half of that message (the
/// reason Telegram names) and removes the dangerous half: anything token-shaped and anything URL-shaped is replaced
/// before the string is handed to a logger. The output is capped so a hostile upstream cannot flood the log.
/// </remarks>
internal static partial class TelegramErrorSummary
{
    private const int _maxLength = 200;

    /// <summary>Sanitized, single-line, length-capped reason. Never contains a URL or a bot token.</summary>
    public static string Sanitize(string? description)
    {
        if (string.IsNullOrWhiteSpace(description))
        {
            return "no reason given";
        }

        // Token first (it can appear bare), then any URL: a Bot API request URL is the shape that actually carries the
        // token, and removing it wholesale is cheaper than proving the token pattern matched inside it.
        var reason = BotPrefixedToken().Replace(description, "bot<redacted>");
        reason = BareToken().Replace(reason, "<redacted>");
        reason = Url().Replace(reason, "<url>");
        reason = Whitespace().Replace(reason, " ").Trim();

        return reason.Length <= _maxLength ? reason : string.Concat(reason.AsSpan(0, _maxLength), "…");
    }

    /// <summary>The token as it appears in a Bot API path: <c>bot123456:AAH…</c>.</summary>
    [GeneratedRegex(@"bot\d+:[A-Za-z0-9_-]+", RegexOptions.CultureInvariant)]
    private static partial Regex BotPrefixedToken();

    /// <summary>A bare token-shaped value: <c>&lt;digits&gt;:&lt;secret&gt;</c>.</summary>
    [GeneratedRegex(@"\d{4,}:[A-Za-z0-9_-]{10,}", RegexOptions.CultureInvariant)]
    private static partial Regex BareToken();

    [GeneratedRegex(@"https?://[^\s""'<>]+", RegexOptions.CultureInvariant)]
    private static partial Regex Url();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex Whitespace();
}
