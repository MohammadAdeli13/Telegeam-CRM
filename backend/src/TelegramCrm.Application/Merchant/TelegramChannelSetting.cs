using System.Text.RegularExpressions;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Canonical, bounded channel identifiers accepted by the shop settings surface and by channel link-on.
/// </summary>
/// <remarks>
/// <para>
/// v0.5.0: every spelling a client realistically sends is canonicalised to <c>@name</c> — a bare handle
/// (<c>jarasapp_official</c>, what the Mini App used to send), an at-prefixed handle, and the four link shapes
/// (<c>https://t.me/…</c>, <c>http://t.me/…</c>, <c>//t.me/…</c>, <c>t.me/…</c>) with an optional <c>@</c> after the
/// host and an optional trailing slash. Surrounding whitespace is trimmed for all of them.
/// </para>
/// <para>
/// Numeric chat ids (<c>-100…</c>) pass through unchanged, so a private channel the bot already belongs to keeps
/// working. Anything else — an empty value after trimming is <c>null</c>; a malformed one — is
/// <c>channel_invalid</c>, never silently accepted: resolution happens later, against the Bot API.
/// </para>
/// </remarks>
public static partial class TelegramChannelSetting
{
    /// <summary>URL schemes stripped before the host check, longest first.</summary>
    private static readonly string[] _schemes = ["https://", "http://", "//"];

    public static string? Normalize(string? value)
    {
        var channel = value?.Trim();
        if (string.IsNullOrEmpty(channel))
        {
            return null;
        }

        channel = StripLinkPrefix(channel);

        // A trailing slash is part of a copy-pasted link, not of the identifier.
        channel = channel.TrimEnd('/');

        if (channel.StartsWith('@'))
        {
            channel = channel[1..];
        }

        if (ChannelId().IsMatch(channel))
        {
            return channel;
        }

        // Telegram usernames are case-insensitive, so the canonical form is lower-case: storing "@Jaras" from one
        // client and "@jaras" from another would let the same channel be linked twice.
        channel = channel.ToLowerInvariant();

        if (Username().IsMatch(channel))
        {
            return "@" + channel;
        }

        throw new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
    }

    private static string StripLinkPrefix(string channel)
    {
        var rest = channel;

        foreach (var scheme in _schemes)
        {
            if (rest.StartsWith(scheme, StringComparison.OrdinalIgnoreCase))
            {
                rest = rest[scheme.Length..];
                break;
            }
        }

        if (rest.StartsWith("t.me", StringComparison.OrdinalIgnoreCase))
        {
            // A real link target is "t.me/<handle>" or "t.me/@handle"; requiring the separator keeps
            // "t.me.example.com" from being mangled into a handle.
            var after = rest[4..];
            if (after.Length == 0 || after[0] is '/' or '@')
            {
                rest = after.TrimStart('/');
                // A pasted share link carries `?start=…` or `#fragment`; neither changes which channel is meant.
                var cut = rest.IndexOfAny(['?', '#']);
                if (cut >= 0)
                {
                    rest = rest[..cut];
                }
            }
        }

        return rest;
    }

    /// <summary>A bare channel handle: a leading letter then 4–31 of <c>[A-Za-z0-9_]</c>.</summary>
    /// <remarks>
    /// Telegram usernames must start with a letter, which is what keeps a numeric chat id typed without the
    /// <c>-100</c> prefix (<c>123456789</c>) from being accepted as <c>@123456789</c> and sent to the Bot API as a
    /// handle. Anything that is neither a channel id nor a valid handle is <c>channel_invalid</c> up front.
    /// </remarks>
    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_]{4,31}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Username();

    /// <summary>A Bot API channel chat id, as returned by <c>getChat</c>.</summary>
    [GeneratedRegex(@"\A-100[0-9]{10}\z", RegexOptions.CultureInvariant)]
    private static partial Regex ChannelId();
}
