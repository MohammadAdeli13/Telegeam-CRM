using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace TelegramCrm.Application.Telegram;

/// <summary>Caption fields extracted from a channel post (v0.4.0-contract §4.3).</summary>
/// <param name="Title">First non-empty line, trimmed and capped at 200 characters; <c>null</c> for an empty caption.</param>
/// <param name="Price">First amount followed by an optional currency marker; <c>null</c> when none parses.</param>
/// <param name="Description">Remaining non-empty lines, capped at 4000 characters; <c>null</c> when empty.</param>
public sealed record ParsedChannelCaption(string? Title, decimal? Price, string? Description);

/// <summary>
/// Dependency-free caption parser for channel-ingestion drafts.
/// </summary>
/// <remarks>
/// Persian and Arabic digits are folded to ASCII before matching, so <c>۱٬۲۰۰٬۰۰۰ تومان</c>, <c>1,200,000</c>
/// and <c>1200000.00 IRT</c> all yield the same price. The parser never throws: an unparsable or empty caption
/// simply yields null fields, because a malformed caption must never fail the outbox consumer.
/// </remarks>
public static partial class ChannelCaptionParser
{
    /// <summary>Title column bound, mirrored by <c>ProductDrafts.Title</c>.</summary>
    public const int MaxTitleLength = 200;

    /// <summary>Description bound.</summary>
    public const int MaxDescriptionLength = 4000;

    private const string _thousandSeparators = "\u066C\u060C,\u00A0 \t";

    /// <summary>Parses <paramref name="caption"/>; every field is independently optional.</summary>
    public static ParsedChannelCaption Parse(string? caption)
    {
        if (string.IsNullOrWhiteSpace(caption))
        {
            return new ParsedChannelCaption(null, null, null);
        }

        try
        {
            var normalized = caption
                .Replace("\r\n", "\n", StringComparison.Ordinal)
                .Replace('\r', '\n');
            var priceText = FoldDigits(normalized);

            var lines = normalized.Split('\n');

            string? title = null;
            var titleIndex = -1;
            for (var i = 0; i < lines.Length; i++)
            {
                if (string.IsNullOrWhiteSpace(lines[i]))
                {
                    continue;
                }

                title = lines[i].Trim();
                titleIndex = i;
                break;
            }

            if (title is not null && title.Length > MaxTitleLength)
            {
                title = title[..MaxTitleLength].TrimEnd();
            }

            decimal? price = null;
            var priceLineIndex = -1;
            var match = PricePattern().Match(priceText);
            if (match.Success)
            {
                price = ParseAmount(match.Groups["num"].Value);

                if (price is not null)
                {
                    // Digit folding is length-preserving, so the match offset maps 1:1 onto the raw caption.
                    priceLineIndex = priceText.AsSpan(0, match.Index).Count('\n');
                }
            }

            string? description = null;
            if (titleIndex >= 0)
            {
                var remaining = lines
                    .Select((line, index) => (line, index))
                    .Where(item => item.index > titleIndex && item.index != priceLineIndex)
                    .Select(item => item.line.Trim())
                    .Where(line => line.Length > 0)
                    .ToList();

                if (remaining.Count > 0)
                {
                    description = string.Join("\n", remaining);
                    if (description.Length > MaxDescriptionLength)
                    {
                        description = description[..MaxDescriptionLength];
                    }
                }
            }

            return new ParsedChannelCaption(title, price, description);
        }
        catch (ArgumentException)
        {
            return new ParsedChannelCaption(null, null, null);
        }
    }

    /// <summary>
    /// Folds Persian (<c>۰..۹</c>), Arabic-Indic (<c>٠..٩</c>) and extended Arabic-Indic (<c>۰..۹</c>) digits to ASCII.
    /// </summary>
    public static string FoldDigits(string value)
    {
        var builder = new StringBuilder(value.Length);
        foreach (var c in value)
        {
            builder.Append(c switch
            {
                >= '\u06F0' and <= '\u06F9' => (char)('0' + (c - '\u06F0')),
                >= '\u0660' and <= '\u0669' => (char)('0' + (c - '\u0660')),
                _ => c,
            });
        }

        return builder.ToString();
    }

    private static decimal? ParseAmount(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var compact = new StringBuilder(raw.Length);
        foreach (var c in raw)
        {
            if (_thousandSeparators.Contains(c))
            {
                continue;
            }

            compact.Append(c);
        }

        var value = compact.ToString();

        // A single '.' with one or two trailing digits is a decimal fraction; anything else is a thousands
        // grouping that survived folding (e.g. 1.200.000) and is stripped.
        var parts = value.Split('.');
        if (parts.Length == 2 &&
            parts[0].Length > 0 &&
            parts[0].All(char.IsAsciiDigit) &&
            parts[1].Length is 1 or 2 &&
            parts[1].All(char.IsAsciiDigit))
        {
            return decimal.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var exact)
                ? exact
                : null;
        }

        value = value.Replace(".", string.Empty, StringComparison.Ordinal);

        if (value.Length == 0 || !value.All(char.IsAsciiDigit))
        {
            return null;
        }

        return decimal.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var amount)
            ? amount
            : null;
    }

    [GeneratedRegex(
        @"(?<num>[0-9][0-9\s,.\u066C\u060C]*)\s*(?:تومان|تومانى|ريال|IRR|IRT|T)?",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase)]
    private static partial Regex PricePattern();
}
