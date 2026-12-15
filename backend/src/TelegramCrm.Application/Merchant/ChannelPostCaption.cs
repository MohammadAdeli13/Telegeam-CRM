using System.Net;
using System.Text;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// The one composer of a channel post body (ADR-0020 decision 1): title, price, strike-through price, one line per
/// specification, the description and a labelled deep link.
/// </summary>
/// <remarks>
/// <para>
/// The publish path (<see cref="ChannelPublishCaptionBuilder.Build"/>), the caption-sync path and the manual share
/// path (<see cref="MerchantShareService"/>) all call <see cref="BuildBody"/>, so a post that is published and the
/// same post prepared for a manual send are byte-identical. Nothing here reads the database: the caller decides
/// the specification order, the shop language and the currency label.
/// </para>
/// <para>
/// Length is measured the way the Bot API measures it: the <em>visible</em> text with the parse-mode tags removed and
/// the HTML entities decoded, counted in UTF-16 code units (a character outside the BMP therefore costs two). Raw
/// markup length is never used, because <c>&amp;</c> is five bytes on the wire and one character in the message.
/// </para>
/// <para>
/// The overflow policy is the ADR's: a body that fits the limit is sent whole; a body that does not is sent as the
/// compact card (title, money, link) plus the remainder — specification lines and description — as ONE plain-text
/// follow-up message. Nothing is ever truncated with an ellipsis, so no content is silently lost.
/// </para>
/// </remarks>
public static class ChannelPostCaption
{
    /// <summary>ASCII unit separator: it cannot occur in merchant-entered text, so it is a safe signature separator.</summary>
    private const char _signatureSeparator = '\u001f';

    /// <summary>
    /// Composes the body of one channel post and the hash that makes delivery idempotent.
    /// </summary>
    /// <param name="title">Product name, as the merchant typed it.</param>
    /// <param name="priceLabel">Formatted selling price, e.g. <c>۵۰,۰۰۰ تومان</c>.</param>
    /// <param name="compareAtLabel">Formatted strike-through price, or <c>null</c> when there is none.</param>
    /// <param name="specifications">Specification rows in the order they must render.</param>
    /// <param name="description">Free-form description; trimmed, and skipped when empty.</param>
    /// <param name="deepLink">Product Mini App link — rendered, but never hashed.</param>
    /// <param name="linkLabel">Anchor text of <paramref name="deepLink"/>, also used by the plain-text twin.</param>
    /// <param name="maxLength">
    /// Visible-character budget of the caption: <see cref="ChannelPublishCaptionBuilder.MaxMediaCaptionLength"/> for a
    /// photo or album post, <see cref="ChannelPublishCaptionBuilder.MaxTextCaptionLength"/> for a text post.
    /// </param>
    /// <exception cref="ArgumentNullException"><paramref name="specifications"/> is <c>null</c>.</exception>
    public static ChannelPublishCaption BuildBody(
        string title,
        string priceLabel,
        string? compareAtLabel,
        IReadOnlyList<ProductSpecificationDto> specifications,
        string? description,
        string deepLink,
        string linkLabel,
        int maxLength)
    {
        ArgumentNullException.ThrowIfNull(specifications);
        ArgumentOutOfRangeException.ThrowIfLessThan(maxLength, 1);

        var descriptionText = description?.Trim();
        var specificationLines = specifications.Select(SpecLine).ToArray();

        // --- Complete HTML body -------------------------------------------------------------------------------
        var html = new List<string>(specificationLines.Length + 5)
        {
            $"<b>{Encode(title)}</b>",
            Encode(priceLabel),
        };
        if (compareAtLabel is not null)
        {
            html.Add($"<s>{Encode(compareAtLabel)}</s>");
        }

        html.AddRange(specificationLines.Select(Encode));
        if (descriptionText is { Length: > 0 })
        {
            html.Add(Encode(descriptionText));
        }

        html.Add(Anchor(deepLink, linkLabel));
        var completeHtml = string.Join('\n', html);

        // --- Plain-text twin ----------------------------------------------------------------------------------
        // Same content and the same labelled link as the HTML caption: the prepared-post preview shows this string
        // (ProductShareDialog), so it has to read like the real post rather than like a bare URL.
        var text = new List<string>(specificationLines.Length + 4) { title, priceLabel };
        if (compareAtLabel is not null)
        {
            text.Add(compareAtLabel);
        }

        text.AddRange(specificationLines);
        if (descriptionText is { Length: > 0 })
        {
            text.Add(descriptionText);
        }

        text.Add($"{linkLabel}: {deepLink}");
        var plainText = string.Join('\n', text);

        // --- Fit or compact + one follow-up -------------------------------------------------------------------
        if (VisibleLength(completeHtml) <= maxLength)
        {
            return new ChannelPublishCaption(completeHtml, plainText, FollowUpText: null, Signature(
                title, priceLabel, compareAtLabel, specificationLines, descriptionText));
        }

        var remainder = Remainder(specificationLines, descriptionText);
        return new ChannelPublishCaption(
            CompactHtml(title, priceLabel, compareAtLabel, deepLink, linkLabel, maxLength),
            plainText,
            remainder,
            Signature(title, priceLabel, compareAtLabel, specificationLines, descriptionText));
    }

    /// <summary>
    /// Length of the text as Telegram counts it: parse-mode tags removed, HTML entities decoded, UTF-16 code units
    /// of the remaining visible characters. Block-level parsing is unnecessary here — the composer only ever emits
    /// <c>&lt;b&gt;</c>, <c>&lt;s&gt;</c> and <c>&lt;a href="…"&gt;</c>.
    /// </summary>
    public static int VisibleLength(string html)
    {
        ArgumentNullException.ThrowIfNull(html);

        var visible = new StringBuilder(html.Length);
        var insideTag = false;
        foreach (var character in html)
        {
            if (character == '<')
            {
                insideTag = true;
                continue;
            }

            if (character == '>')
            {
                insideTag = false;
                continue;
            }

            if (!insideTag)
            {
                visible.Append(character);
            }
        }

        return WebUtility.HtmlDecode(visible.ToString()).Length;
    }

    /// <summary>One rendered specification line: <c>key: value</c>, or the selected options joined as the value.</summary>
    public static string SpecLine(ProductSpecificationDto row) =>
        $"{row.Key}: {(row.Values is { Count: > 0 } ? string.Join("، ", row.Values) : row.Value)}";

    /// <summary>The compact card: title (trimmed to the budget), money and the labelled link.</summary>
    private static string CompactHtml(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string deepLink,
        string linkLabel,
        int maxLength)
    {
        var anchor = Anchor(deepLink, linkLabel);
        var money = Encode(priceLabel) +
            (compareAtLabel is null ? string.Empty : $"\n<s>{Encode(compareAtLabel)}</s>");

        // Two hard line breaks surround the money line; whatever is left belongs to the title.
        var titleBudget = Math.Max(0, maxLength - VisibleLength(anchor) - VisibleLength(money) - 2);
        return $"<b>{EncodeWithin(title, titleBudget)}</b>\n{money}\n{anchor}";
    }

    /// <summary>The overflow remainder as plain text, or <c>null</c> when the compact card already says everything.</summary>
    private static string? Remainder(string[] specificationLines, string? descriptionText)
    {
        var lines = new List<string>(specificationLines.Length + 1);
        lines.AddRange(specificationLines);
        if (descriptionText is { Length: > 0 })
        {
            lines.Add(descriptionText);
        }

        return lines.Count == 0 ? null : string.Join('\n', lines);
    }

    /// <summary>
    /// Content signature of the post: everything a reader can see, in the order it is rendered, and deliberately
    /// <em>not</em> the deep link — the link is signed with a rotating token, so including it would make every queued
    /// update believe the post had changed and edit it forever. Order-sensitive on purpose: reordering the sheet
    /// reorders the rendered lines, which is a visible change.
    /// </summary>
    private static string Signature(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string[] specificationLines,
        string? descriptionText)
    {
        var fields = new List<string>(specificationLines.Length + 4)
        {
            title,
            priceLabel,
            compareAtLabel ?? string.Empty,
        };

        fields.AddRange(specificationLines);
        fields.Add(descriptionText ?? string.Empty);

        return ChannelPublishCaptionBuilder.Hash(string.Join(_signatureSeparator, fields));
    }

    private static string Anchor(string deepLink, string linkLabel) =>
        $"<a href=\"{Encode(deepLink)}\">{Encode(linkLabel)}</a>";

    private static string Encode(string value) => WebUtility.HtmlEncode(value);

    /// <summary>Encodes <paramref name="value"/> keeping the visible length within <paramref name="budget"/>.</summary>
    private static string EncodeWithin(string value, int budget)
    {
        var encoded = new StringBuilder(budget);
        var used = 0;
        foreach (var rune in value.EnumerateRunes())
        {
            // The decoded rune is what the reader sees; escaping only widens the wire form.
            if (used + rune.Utf16SequenceLength > budget)
            {
                break;
            }

            encoded.Append(Encode(rune.ToString()));
            used += rune.Utf16SequenceLength;
        }

        return encoded.ToString();
    }
}
