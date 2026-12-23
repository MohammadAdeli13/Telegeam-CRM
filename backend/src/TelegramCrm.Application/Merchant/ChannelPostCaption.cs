using System.Globalization;
using System.Text;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// The canonical content of one channel post, before any rendering (v0.4.1-contract §A.2): everything a reader can
/// see, and nothing else. The publish path, the caption-sync path and the manual «پست آماده برای کانال» path all
/// build this record, which is what makes the three of them byte-identical.
/// </summary>
/// <param name="Title">Product name, as the merchant typed it. Rendered bold on the first line.</param>
/// <param name="PriceLabel">Formatted selling price, e.g. <c>۵۰۰٬۰۰۰ تومان</c>.</param>
/// <param name="CompareAtLabel">Formatted previous price, or <c>null</c> when there is none to show.</param>
/// <param name="IsSoldOut">When true the price line is replaced by the sold-out label (§A.2 G4).</param>
/// <param name="Specifications">Specification rows in the order they must render.</param>
/// <param name="Description">Free-form description; trimmed, and skipped when empty.</param>
/// <param name="DeepLink">Product Mini App link. Rendered in the CTA, and hashed — never used for layout.</param>
/// <param name="Labels">The copy and the line direction of the shop's default language.</param>
/// <param name="Variants">Display-only variant rows (v0.7.0 §3.1), or <c>null</c> for a variant-less product.</param>
public sealed record ProductCaptionInput(
    string Title,
    string PriceLabel,
    string? CompareAtLabel,
    bool IsSoldOut,
    IReadOnlyList<CaptionSpecificationRow> Specifications,
    string? Description,
    string DeepLink,
    ChannelCaptionLabels Labels,
    // v0.7.0 (§3.1): display-only variant rows («Label: price»), already capped at ten by the builder and
    // carrying no id — a channel reader can never deep-link a variant. Null/empty renders exactly the
    // pre-variant caption.
    IReadOnlyList<VariantCaptionRow>? Variants = null);

/// <summary>One display-only variant row of a channel caption (v0.7.0 §3.1): the merchant label and its
/// formatted price, or the sold-out flag when that variant has no stock. No identifiers, no links.</summary>
public sealed record VariantCaptionRow(string Label, string PriceLabel, bool IsSoldOut);

/// <summary>
/// Raised when even the compact card — title, price and the CTA — cannot fit the ceiling (§A.5 rule 3), i.e. the
/// merchant's title alone is longer than a whole caption. Nothing sensible can be rendered, so the post is refused with
/// <c>channel_caption_too_long</c> (a deterministic 422 through the standard domain-error mapping) instead of being
/// published truncated.
/// </summary>
public sealed class ChannelCaptionTooLongException : DomainException
{
    public ChannelCaptionTooLongException(int requiredLength, int ceiling)
        : base(
            ChannelPublishRules.CaptionTooLongErrorCode,
            $"The product title is too long to publish: the compact card needs {requiredLength} visible characters " +
            $"and the caption allows {ceiling}.")
    {
        RequiredLength = requiredLength;
        Ceiling = ceiling;
    }

    /// <summary>Visible characters the compact card needs.</summary>
    public int RequiredLength { get; }

    /// <summary>Visible characters the caption allows.</summary>
    public int Ceiling { get; }
}

/// <summary>
/// The one composer of a channel post (ADR-0020 decision 1, v0.4.1-contract §A): a bold title line, a bold price line
/// and an optional struck-through compare-at line as the header — all outside every quote — then a blockquote of
/// specifications, a separate blockquote of description, and the CTA link outside every quote.
/// </summary>
/// <remarks>
/// <para>The layout, in the fixed order HEADER (title + price) → SPECS → DESC → CTA, with exactly one blank line
/// between blocks and never a blank line inside one:</para>
/// <code>
/// &lt;b&gt;{title}&lt;/b&gt;
/// &lt;b&gt;قیمت: {money}&lt;/b&gt;
/// &lt;s&gt;قیمت پیشین: {money}&lt;/s&gt;
///
/// &lt;blockquote&gt;&lt;b&gt;مشخصات&lt;/b&gt;
/// • &lt;b&gt;جنس:&lt;/b&gt; ‎cotton 100%‎
/// • &lt;b&gt;رنگ:&lt;/b&gt; سفید، کرم&lt;/blockquote&gt;
///
/// &lt;blockquote expandable&gt;&lt;b&gt;توضیحات&lt;/b&gt;
/// {description}&lt;/blockquote&gt;
///
/// &lt;a href="{deepLink}"&gt;&lt;b&gt;مشاهده و خرید محصول&lt;/b&gt;&lt;/a&gt;
/// </code>
/// <para>
/// The three header lines are adjacent — one newline, no blank line — so the channel's first-line preview still starts
/// with the product name and the price reads as part of the header rather than as a quote. Everything is measured
/// post-parse (<see cref="ChannelCaptionMarkup.VisibleLength"/>), so a ceiling of 1024 (media) or 4096 (text) is a real
/// ceiling. Fitting only ever happens between blocks or between whole lines: the description block is atomic in the
/// caption, bullets are atomic, and no tag is ever sliced. That is why an overflowing post is a compact card plus ONE
/// follow-up message (ADR-0020 D1) instead of an ellipsis.
/// </para>
/// <para>
/// Nothing here reads the database or knows about Telegram: the caller decides the specification order, the shop
/// language, the currency label and the ceiling.
/// </para>
/// </remarks>
public static class ChannelPostCaption
{
    /// <summary>
    /// Version of the content model the hash is taken over (§A.2, §A.7). Bump it whenever a rendering rule changes what
    /// a reader sees for identical merchant data, so every live post is re-edited exactly once instead of never.
    /// </summary>
    public const int FormatVersion = 4;

    /// <summary>
    /// A description longer than this many visible characters is rendered in an <c>expandable</c> blockquote
    /// (§A.2 G6), so a long description does not push the CTA off the first screen.
    /// </summary>
    public const int ExpandableDescriptionThreshold = 280;

    /// <summary>ASCII unit separator: it cannot occur in merchant text, so it is a safe hash-field separator.</summary>
    private const char _signatureSeparator = '\u001f';

    /// <summary>Composes the caption and its follow-up, both guaranteed to fit their ceilings.</summary>
    /// <param name="input">The canonical content of the post.</param>
    /// <param name="maxVisibleLength">
    /// Visible-character ceiling of the caption: <see cref="ChannelPublishCaptionBuilder.MaxMediaCaptionLength"/> for a
    /// photo or album post, <see cref="ChannelPublishCaptionBuilder.MaxTextCaptionLength"/> for a text post.
    /// </param>
    /// <exception cref="ArgumentNullException"><paramref name="input"/> or its specifications are <c>null</c>.</exception>
    /// <exception cref="ChannelCaptionTooLongException">Even the compact card exceeds the ceiling.</exception>
    public static ChannelPublishCaption Compose(ProductCaptionInput input, int maxVisibleLength)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(input.Specifications);
        ArgumentNullException.ThrowIfNull(input.Labels);
        ArgumentOutOfRangeException.ThrowIfLessThan(maxVisibleLength, 1);

        var labels = input.Labels;
        var title = ChannelCaptionMarkup.CollapseToSingleLine(input.Title);
        var description = ChannelCaptionMarkup.CollapseToSingleLine(input.Description);

        var header = BuildHeader(input, title);
        var callToAction = BuildCallToAction(input, labels);

        // --- Rule 3: the compact card is the floor. If it does not fit, nothing legal can be published. -----------
        var compact = LengthOf(header, callToAction);
        if (compact > maxVisibleLength)
        {
            throw new ChannelCaptionTooLongException(compact, maxVisibleLength);
        }

        var captionBlocks = new List<RenderedBlock>(4) { header };

        // --- VARIANTS (v0.7.0 §3.1): display-only rows right after the header, packed like specs — whole
        // block when it fits, else as many whole rows as fit, the rest to the follow-up. Empty for a
        // variant-less product, which leaves every length below exactly as it was pre-variant. ------------
        var variantBullets = BuildVariantBullets(input.Variants ?? [], labels);
        var variantRemaining = new List<Bullet>(variantBullets);
        if (variantBullets.Count > 0)
        {
            var whole = Quote(labels.VariantsHeading, variantBullets, expandable: false);
            if (LengthOf(captionBlocks, whole, callToAction) <= maxVisibleLength)
            {
                captionBlocks.Add(whole);
                variantRemaining.Clear();
            }
            else
            {
                var packed = new List<Bullet>(variantBullets.Count);
                foreach (var bullet in variantBullets)
                {
                    packed.Add(bullet);
                    if (LengthOf(captionBlocks, Quote(labels.VariantsHeading, packed, expandable: false), callToAction) >
                        maxVisibleLength)
                    {
                        packed.RemoveAt(packed.Count - 1);
                        break;
                    }
                }

                if (packed.Count > 0)
                {
                    captionBlocks.Add(Quote(labels.VariantsHeading, packed, expandable: false));
                }

                variantRemaining = variantBullets.Skip(packed.Count).ToList();
            }
        }

        // --- SPECS: the whole block when it fits, otherwise as many whole bullets as fit (rules 4 and 5) ---------
        var bullets = BuildBullets(input.Specifications, labels.IsRightToLeft);
        var remaining = new List<Bullet>(bullets);
        if (bullets.Count > 0)
        {
            var whole = Quote(labels.SpecificationsHeading, bullets, expandable: false);
            if (LengthOf(captionBlocks, whole, callToAction) <= maxVisibleLength)
            {
                captionBlocks.Add(whole);
                remaining.Clear();
            }
            else
            {
                var packed = new List<Bullet>(bullets.Count);
                foreach (var bullet in bullets)
                {
                    packed.Add(bullet);
                    if (LengthOf(captionBlocks, Quote(labels.SpecificationsHeading, packed, expandable: false), callToAction) >
                        maxVisibleLength)
                    {
                        packed.RemoveAt(packed.Count - 1);
                        break;
                    }
                }

                if (packed.Count > 0)
                {
                    captionBlocks.Add(Quote(labels.SpecificationsHeading, packed, expandable: false));
                }

                remaining = bullets.Skip(packed.Count).ToList();
            }
        }

        // --- DESC is atomic in the caption (rule 6): it moves whole to the follow-up rather than being halved -----
        var descriptionBlock = description.Length == 0
            ? null
            : BuildDescriptionBlock(labels.DescriptionHeading, description);
        var descriptionPlaced = false;
        if (descriptionBlock is not null && LengthOf(captionBlocks, descriptionBlock, callToAction) <= maxVisibleLength)
        {
            captionBlocks.Add(descriptionBlock);
            descriptionPlaced = true;
        }

        captionBlocks.Add(callToAction);

        // --- Follow-up: the dropped variant rows, bullets and/or the description, one message, same block grammar (rule 7) ------
        var followUpBlocks = new List<RenderedBlock>(3);
        var followUpCeiling = ChannelPublishCaptionBuilder.MaxTextCaptionLength;

        if (variantRemaining.Count > 0)
        {
            var fitting = new List<Bullet>(variantRemaining);
            while (fitting.Count > 0)
            {
                var candidate = Quote(labels.VariantsHeading, fitting, expandable: false);
                var separator = followUpBlocks.Count > 0 ? 2 : 0;
                if (LengthOf(followUpBlocks) + separator + candidate.VisibleLength <= followUpCeiling)
                {
                    followUpBlocks.Add(candidate);
                    break;
                }

                fitting.RemoveAt(fitting.Count - 1);
            }
        }

        if (remaining.Count > 0)
        {
            var fitting = new List<Bullet>(remaining);
            while (fitting.Count > 0)
            {
                var candidate = Quote(labels.SpecificationsHeading, fitting, expandable: false);
                if (LengthOf(followUpBlocks, candidate) <= followUpCeiling)
                {
                    followUpBlocks.Add(candidate);
                    break;
                }

                fitting.RemoveAt(fitting.Count - 1);
            }
        }

        if (descriptionBlock is not null && !descriptionPlaced)
        {
            var separator = followUpBlocks.Count > 0 ? 2 : 0;
            var budget = followUpCeiling - LengthOf(followUpBlocks) - separator;
            var fitted = FitDescription(labels.DescriptionHeading, description, budget);
            if (fitted is not null)
            {
                followUpBlocks.Add(fitted);
            }
        }

        // The plain-text twin is the post in reading order — header, every specification, the whole description, then
        // the CTA line — regardless of which of those blocks had to move into the follow-up message. A consumer that
        // cannot render Telegram HTML therefore always sees the same text, in the same order, with the link last.
        var logicalBlocks = new List<RenderedBlock>(5) { header };
        if (variantBullets.Count > 0)
        {
            logicalBlocks.Add(Quote(labels.VariantsHeading, variantBullets, expandable: false));
        }

        if (bullets.Count > 0)
        {
            logicalBlocks.Add(Quote(labels.SpecificationsHeading, bullets, expandable: false));
        }

        if (descriptionBlock is not null)
        {
            logicalBlocks.Add(descriptionBlock);
        }

        logicalBlocks.Add(callToAction);

        var captionHtml = Join(captionBlocks, [], block => block.Html);
        var completeText = Join(logicalBlocks, [], block => block.Text);
        var followUpHtml = followUpBlocks.Count == 0 ? string.Empty : Join(followUpBlocks, [], block => block.Html);
        var followUpText = followUpBlocks.Count == 0 ? string.Empty : Join(followUpBlocks, [], block => block.Text);
        var visibleLength = ChannelCaptionMarkup.VisibleLength(captionHtml);

        ChannelCaptionMarkup.AssertWellFormed(captionHtml, maxVisibleLength);
        if (followUpHtml.Length > 0)
        {
            ChannelCaptionMarkup.AssertWellFormed(followUpHtml, followUpCeiling);
        }

        return new ChannelPublishCaption(
            captionHtml,
            completeText,
            followUpHtml,
            followUpText,
            visibleLength,
            Signature(input, title, description),
            FormatVersion);
    }

    /// <summary>One rendered specification line in plain text: <c>key: value</c>, or the options joined.</summary>
    public static string SpecLine(ProductSpecificationDto row) => $"{row.Key}: {SpecValue(row, rightToLeft: true)}";

    /// <summary>One rendered v0.11.0 §4.6 caption row in plain text: <c>label: displayValue</c>.</summary>
    public static string SpecLine(CaptionSpecificationRow row) => $"{row.LabelFa}: {row.DisplayValue}";

    /// <summary>
    /// Length of <paramref name="html"/> as Telegram counts it: tags removed, entities decoded, UTF-16 code units.
    /// </summary>
    public static int VisibleLength(string html) => ChannelCaptionMarkup.VisibleLength(html);

    /// <summary>
    /// The value of a specification row: its selected options joined with the list separator of the shop's language, or
    /// its free-form value. A Persian shop must not print an English comma inside an RTL sentence, and vice versa.
    /// </summary>
    private static string SpecValue(ProductSpecificationDto row, bool rightToLeft) =>
        row.Values is { Count: > 0 }
            ? string.Join(rightToLeft ? "، " : ", ", row.Values)
            : row.Value;

    /// <summary>
    /// The header (§A.2 G3, G4): the bold title, then the bold price line, then the struck-through compare-at line —
    /// three <em>adjacent</em> lines outside every quote, no blank line inside the header. The header is one block, so
    /// it is separated from the specification quote by exactly one blank line (G2), and the channel preview still opens
    /// with the product name.
    /// </summary>
    private static RenderedBlock BuildHeader(ProductCaptionInput input, string title)
    {
        var html = new StringBuilder();
        html.Append("<b>").Append(ChannelCaptionMarkup.Escape(title)).Append("</b>");
        var text = new StringBuilder(title);

        if (input.IsSoldOut)
        {
            html.Append('\n').Append("<b>").Append(ChannelCaptionMarkup.Escape(input.Labels.SoldOutLabel)).Append("</b>");
            text.Append('\n').Append(input.Labels.SoldOutLabel);
        }
        else
        {
            html
                .Append('\n')
                .Append("<b>")
                .Append(ChannelCaptionMarkup.Escape(input.Labels.PriceHeading))
                .Append(": ")
                .Append(ChannelCaptionMarkup.Escape(input.PriceLabel))
                .Append("</b>");
            text.Append('\n').Append(input.Labels.PriceHeading).Append(": ").Append(input.PriceLabel);
        }

        // v0.8.1: one bold stock-status line, right after the price / sold-out line. It lives in the header,
        // which is a single unsplittable block, so it is always rendered and never pushed to a follow-up.
        var stockLabel = input.IsSoldOut ? input.Labels.OutOfStockLabel : input.Labels.InStockLabel;
        html.Append('\n').Append("<b>").Append(ChannelCaptionMarkup.Escape(stockLabel)).Append("</b>");
        text.Append('\n').Append(stockLabel);

        // The strike-through survives «ناموجود»: it explains why the product is not worth buying right now.
        if (!string.IsNullOrEmpty(input.CompareAtLabel))
        {
            html
                .Append('\n')
                .Append("<s>")
                .Append(ChannelCaptionMarkup.Escape(input.Labels.CompareAtHeading))
                .Append(": ")
                .Append(ChannelCaptionMarkup.Escape(input.CompareAtLabel))
                .Append("</s>");
            text.Append('\n').Append(input.Labels.CompareAtHeading).Append(": ").Append(input.CompareAtLabel);
        }

        return new RenderedBlock(html.ToString(), text.ToString());
    }

    /// <summary>The CTA (§A.2 G7): one line outside every quote, in bold, with an attribute-escaped URL.</summary>
    private static RenderedBlock BuildCallToAction(ProductCaptionInput input, ChannelCaptionLabels labels)
    {
        var label = ChannelCaptionMarkup.Escape(labels.CallToAction);
        return new RenderedBlock(
            $"<a href=\"{ChannelCaptionMarkup.Escape(input.DeepLink)}\"><b>{label}</b></a>",
            $"{labels.CallToAction}: {input.DeepLink}");
    }

    private static RenderedBlock BuildDescriptionBlock(string heading, string description)
    {
        var escaped = ChannelCaptionMarkup.Escape(description);
        var expandable = ChannelCaptionMarkup.VisibleLength(escaped) > ExpandableDescriptionThreshold;
        return Quote(heading, [escaped], [description], expandable);
    }

    /// <summary>
    /// The description rendered so that the block around it fits <paramref name="budget"/> visible characters, split at a
    /// sentence boundary, then a word boundary, then a code point (§A.5 rule 2) — never inside a tag and never with an
    /// ellipsis. Returns <c>null</c> when not even the heading plus one word fits.
    /// </summary>
    private static RenderedBlock? FitDescription(string heading, string description, int budget)
    {
        var headingLength = ChannelCaptionMarkup.VisibleLength($"<b>{ChannelCaptionMarkup.Escape(heading)}</b>");
        var bodyBudget = budget - headingLength - 1; // heading, newline, body
        if (bodyBudget <= 0)
        {
            return null;
        }

        var fitted = FitText(description, bodyBudget);
        return fitted.Length == 0 ? null : BuildDescriptionBlock(heading, fitted);
    }

    /// <summary>Longest prefix of <paramref name="text"/> that fits <paramref name="budget"/>, cut on a boundary.</summary>
    private static string FitText(string text, int budget)
    {
        foreach (var units in new[]
                 {
                     ChannelCaptionMarkup.SplitSentences(text),
                     ChannelCaptionMarkup.SplitWords(text),
                     ChannelCaptionMarkup.SplitCodePoints(text),
                 })
        {
            var used = 0;
            var builder = new StringBuilder(Math.Min(text.Length, Math.Max(budget, 1)));
            foreach (var unit in units)
            {
                var width = ChannelCaptionMarkup.VisibleLength(ChannelCaptionMarkup.Escape(unit));
                if (used + width > budget)
                {
                    break;
                }

                used += width;
                builder.Append(unit);
            }

            var packed = builder.ToString().TrimEnd();
            if (packed.Length > 0)
            {
                return packed;
            }
        }

        return string.Empty;
    }

    /// <summary>
    /// The variant rows as bullets (v0.7.0 §3.1): «• {label}: {price}», or the sold-out label in place of the
    /// price for a variant with no stock — the header's own rule, per row. Labels are merchant text and go
    /// through the same single-line collapse and HTML escape as specification rows; the row carries no id
    /// and no link, so nothing here can be deep-linked to a variant.
    /// </summary>
    private static List<Bullet> BuildVariantBullets(IReadOnlyList<VariantCaptionRow> rows, ChannelCaptionLabels labels)
    {
        var bullets = new List<Bullet>(rows.Count);
        foreach (var row in rows)
        {
            if (row is null)
            {
                continue;
            }

            var label = ChannelCaptionMarkup.CollapseToSingleLine(row.Label);
            var value = row.IsSoldOut
                ? labels.SoldOutLabel
                : ChannelCaptionMarkup.CollapseToSingleLine(row.PriceLabel);
            var displayed = labels.IsRightToLeft ? ChannelCaptionMarkup.IsolateLtr(value) : value;

            var html = label.Length == 0
                ? $"• {ChannelCaptionMarkup.Escape(displayed)}"
                : $"• <b>{ChannelCaptionMarkup.Escape(label)}:</b> {ChannelCaptionMarkup.Escape(displayed)}";
            var text = label.Length == 0 ? $"• {value}" : $"• {label}: {value}";

            bullets.Add(new Bullet(html, text));
        }

        return bullets;
    }

    private static List<Bullet> BuildBullets(IReadOnlyList<CaptionSpecificationRow> rows, bool rightToLeft)
    {
        var bullets = new List<Bullet>(rows.Count);
        string? currentGroup = null;
        foreach (var row in rows)
        {
            if (row is null)
            {
                continue;
            }

            // §4.6: a non-empty GroupFa starts a new group block introduced by a bare "{GroupFa}"
            // header line (no bullet); the rows that follow render as "• {LabelFa}: {DisplayValue}".
            var group = ChannelCaptionMarkup.CollapseToSingleLine(row.GroupFa);
            if (group.Length > 0 && !string.Equals(group, currentGroup, StringComparison.Ordinal))
            {
                currentGroup = group;
                bullets.Add(new Bullet(
                    $"<b>{ChannelCaptionMarkup.Escape(group)}</b>",
                    group));
            }
            else if (group.Length == 0)
            {
                currentGroup = null;
            }

            var label = ChannelCaptionMarkup.CollapseToSingleLine(row.LabelFa);
            var value = ChannelCaptionMarkup.CollapseToSingleLine(row.DisplayValue);

            // §A.3: an LTR token inside an RTL line is wrapped in LRM marks, or the reader sees «i7 Core P1150».
            var displayed = rightToLeft ? ChannelCaptionMarkup.IsolateLtr(value) : value;
            var escaped = ChannelCaptionMarkup.Escape(displayed);

            var html = label.Length == 0
                ? $"• {escaped}"
                : $"• <b>{ChannelCaptionMarkup.Escape(label)}:</b> {escaped}";
            var text = label.Length == 0 ? $"• {value}" : $"• {label}: {value}";

            bullets.Add(new Bullet(html, text));
        }

        return bullets;
    }

    private static RenderedBlock Quote(string heading, string[] htmlLines, string[] textLines, bool expandable)
    {
        var lines = new List<string>(htmlLines.Length + 1);
        if (heading.Length > 0)
        {
            lines.Add($"<b>{ChannelCaptionMarkup.Escape(heading)}</b>");
        }

        lines.AddRange(htmlLines);

        var open = expandable ? "<blockquote expandable>" : "<blockquote>";
        var html = new StringBuilder();
        html.Append(open).Append(string.Join('\n', lines)).Append("</blockquote>");

        var text = string.Join('\n', heading.Length == 0
            ? textLines
            : textLines.Prepend(heading));

        return new RenderedBlock(html.ToString(), text);
    }

    private static RenderedBlock Quote(string heading, IReadOnlyList<Bullet> bullets, bool expandable) =>
        Quote(
            heading,
            bullets.Select(bullet => bullet.Html).ToArray(),
            bullets.Select(bullet => bullet.Text).ToArray(),
            expandable);

    private static string Join(
        IReadOnlyList<RenderedBlock> head,
        IReadOnlyList<RenderedBlock> tail,
        Func<RenderedBlock, string> selector)
    {
        var parts = head.Select(selector).ToList();
        parts.AddRange(tail.Select(selector));
        return string.Join("\n\n", parts);
    }

    private static int LengthOf(IReadOnlyList<RenderedBlock> blocks)
    {
        if (blocks.Count == 0)
        {
            return 0;
        }

        var total = 0;
        foreach (var block in blocks)
        {
            total += block.VisibleLength;
        }

        return total + 2 * (blocks.Count - 1);
    }

    private static int LengthOf(IReadOnlyList<RenderedBlock> head, RenderedBlock middle, RenderedBlock tail) =>
        LengthOf([.. head, middle, tail]);

    private static int LengthOf(IReadOnlyList<RenderedBlock> head, RenderedBlock tail) =>
        LengthOf([.. head, tail]);

    private static int LengthOf(params RenderedBlock[] blocks) => LengthOf((IReadOnlyList<RenderedBlock>)blocks);

    /// <summary>
    /// Content signature of the post (§A.7, ADR-0020 D1): the format version, then every field a reader can see in
    /// render order, then the CTA label. Order-sensitive on purpose — reordering the sheet reorders the bullets.
    /// The <em>rendered HTML is never hashed</em>, so a presentation change does not make every channel post edit
    /// itself, and the <em>deep link is never hashed</em> because it is signed per publish: hashing it would turn
    /// every publish into a revision. Content changes (title, price, compare-at, sold-out, a spec, the description)
    /// do change the hash.
    /// </summary>
    private static string Signature(ProductCaptionInput input, string title, string description)
    {
        var labels = input.Labels;
        var fields = new List<string>(10 + input.Specifications.Count * 2)
        {
            FormatVersion.ToString(CultureInfo.InvariantCulture),
            title,
            input.PriceLabel ?? string.Empty,
            input.CompareAtLabel ?? string.Empty,
            input.IsSoldOut ? labels.SoldOutLabel : string.Empty,
        };

        foreach (var row in input.Specifications)
        {
            if (row is null)
            {
                continue;
            }

            if (!string.IsNullOrEmpty(row.GroupFa))
            {
                fields.Add(row.GroupFa);
            }

            fields.Add(row.LabelFa ?? string.Empty);
            fields.Add(row.DisplayValue ?? string.Empty);
        }

        // v0.7.0 §3.1: the visible variant rows join the signature only when present, so a variant-less
        // product hashes byte-identically to its pre-variant post (no FormatVersion bump — identical
        // merchant data renders identically), while adding/editing a variant re-edits the live post once.
        if (input.Variants is { Count: > 0 } variantRows)
        {
            foreach (var row in variantRows)
            {
                if (row is null)
                {
                    continue;
                }

                fields.Add(row.Label ?? string.Empty);
                fields.Add(row.IsSoldOut ? labels.SoldOutLabel : row.PriceLabel ?? string.Empty);
            }
        }

        fields.Add(description);
        fields.Add(labels.CallToAction);

        return ChannelPublishCaptionBuilder.Hash(string.Join(_signatureSeparator, fields));
    }

    /// <summary>A rendered block: its HTML, its plain-text twin, and the length Telegram will count.</summary>
    private sealed record RenderedBlock(string Html, string Text)
    {
        /// <summary>Visible characters of the rendered block, its own newlines included.</summary>
        public int VisibleLength { get; } = ChannelCaptionMarkup.VisibleLength(Html);
    }

    /// <summary>One rendered specification bullet.</summary>
    private sealed record Bullet(string Html, string Text);
}
