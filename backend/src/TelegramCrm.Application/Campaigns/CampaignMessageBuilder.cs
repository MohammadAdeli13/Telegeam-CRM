using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Application.Telegram.Payloads;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// Assembles the one message shape a campaign can ever produce (v0.6.0-contract §5.5): a constant shop header, the
/// merchant's body with the two supported placeholders substituted, and the inline keyboard carrying the optional CTA
/// plus the mandatory opt-out button.
/// </summary>
/// <remarks>
/// <para>
/// The order matters and is the whole point of this class: <b>substitute, then encode</b>. Encoding first would turn a
/// shop literally named <c>&amp;</c> into <c>&amp;amp;</c> on the buyer's screen, and skipping the encode lets a shop
/// name or a customer name inject Bot API markup — the text is sent with <c>parse_mode=HTML</c>, so an unescaped
/// <c>&lt;b&gt;</c> in a shop name is a formatting bug at best and a rejection at worst.
/// </para>
/// <para>
/// Unknown <c>{tokens}</c> are dropped rather than shown: a merchant typing <c>{discount}</c> must not ship the literal
/// braces to a thousand buyers. Create-time validation rejects them with <c>campaign_body_invalid</c>, and this class
/// stays defensive so a campaign created before a template change can still be delivered.
/// </para>
/// </remarks>
public sealed partial class CampaignMessageBuilder
{
    /// <summary>Placeholder replaced by the buyer's display name.</summary>
    public const string CustomerNameToken = "{customer_name}";

    /// <summary>Placeholder replaced by the shop name.</summary>
    public const string ShopNameToken = "{shop_name}";

    /// <summary>The complete placeholder vocabulary; anything else is a validation error and is stripped at render time.</summary>
    public static readonly IReadOnlyList<string> KnownTokens = new[] { CustomerNameToken, ShopNameToken };

    /// <summary>U+2067 FIRST STRONG ISOLATE: starts a bidi isolate around one substituted value.</summary>
    public const char RtlIsolate = '\u2067';

    /// <summary>U+2069 POP DIRECTIONAL ISOLATE: closes the isolate opened by <see cref="RtlIsolate"/>.</summary>
    public const char IsolatePop = '\u2069';

    /// <summary>U+200F RIGHT-TO-LEFT MARK: pins the paragraph direction of a Persian message.</summary>
    public const char RtlMark = '\u200F';

    private readonly MiniAppLinkBuilder _links;

    public CampaignMessageBuilder(MiniAppLinkBuilder links)
    {
        _links = links;
    }

    [GeneratedRegex(@"\{[A-Za-z0-9_]+\}", RegexOptions.CultureInvariant)]
    private static partial Regex TokenPattern();

    /// <summary>Returns every placeholder in <paramref name="template"/> that this feature cannot substitute.</summary>
    public static IReadOnlyList<string> FindUnknownTokens(string? template)
    {
        if (string.IsNullOrEmpty(template))
        {
            return Array.Empty<string>();
        }

        var unknown = new List<string>();
        foreach (Match match in TokenPattern().Matches(template))
        {
            if (!KnownTokens.Contains(match.Value, StringComparer.Ordinal) && !unknown.Contains(match.Value, StringComparer.Ordinal))
            {
                unknown.Add(match.Value);
            }
        }

        return unknown;
    }

    /// <summary>
    /// Renders a template into Bot API HTML: literal runs and substituted values are both HTML-encoded, unknown tokens
    /// disappear, and — in Persian — every substituted value is wrapped in a bidi isolate so a Latin customer or shop
    /// name cannot reorder the surrounding sentence (ADR-0020 D4 / §1.3.2 of the sweep).
    /// </summary>
    public static string RenderBody(string template, string customerName, string shopName, bool persian)
    {
        ArgumentNullException.ThrowIfNull(template);

        var builder = new StringBuilder(template.Length + 64);
        var cursor = 0;

        foreach (Match match in TokenPattern().Matches(template))
        {
            builder.Append(WebUtility.HtmlEncode(template[cursor..match.Index]));
            builder.Append(match.Value switch
            {
                CustomerNameToken => Isolate(WebUtility.HtmlEncode(customerName), persian),
                ShopNameToken => Isolate(WebUtility.HtmlEncode(shopName), persian),
                _ => string.Empty,
            });
            cursor = match.Index + match.Length;
        }

        builder.Append(WebUtility.HtmlEncode(template[cursor..]));
        return builder.ToString();
    }

    /// <summary>
    /// Wraps one substituted value in U+2067 … U+2069 for Persian output; English output is returned untouched so it
    /// stays LTR-clean (a stray RLM in an English message is a visible artifact in some clients).
    /// </summary>
    public static string Isolate(string value, bool persian) => persian
        ? string.Concat(RtlIsolate, value, IsolatePop)
        : value;

    /// <summary>Builds the header line, e.g. <c>📢 پیام از فروشگاه «نان بربری»</c>.</summary>
    public static string BuildHeader(string shopName, bool persian) => persian
        ? $"📢 پیام از فروشگاه «{Isolate(WebUtility.HtmlEncode(shopName), persian: true)}»"
        : $"📢 Message from {WebUtility.HtmlEncode(shopName)}";

    /// <summary>
    /// Composes the final text and keyboard for one buyer.
    /// </summary>
    /// <param name="messageBody">Merchant template, unencoded.</param>
    /// <param name="ctaType">Which optional link button the campaign carries.</param>
    /// <param name="ctaProductId">Product of a <see cref="CampaignCta.Product"/> button.</param>
    /// <param name="shop">Tenant snapshot the worker loaded once per batch.</param>
    /// <param name="customerName">Buyer name for <c>{customer_name}</c>; a neutral greeting when absent.</param>
    public CampaignMessage Build(
        string messageBody,
        CampaignCta ctaType,
        Guid? ctaProductId,
        CampaignShopSnapshot shop,
        string? customerName)
    {
        var persian = shop.IsPersian;
        var name = string.IsNullOrWhiteSpace(customerName)
            ? (persian ? "مشتری عزیز" : "valued customer")
            : customerName.Trim();

        var text = BuildHeader(shop.Name, persian) + "\n\n" + RenderBody(messageBody, name, shop.Name, persian);

        // A Persian message is pinned RTL: without the leading mark, a body that starts with a Latin customer name (or a
        // body that begins with the substituted value) can flip the paragraph direction in Telegram's renderer.
        if (persian)
        {
            text = string.Concat(RtlMark, text);
        }

        var ctaUrl = ctaType switch
        {
            CampaignCta.Storefront => _links.BuildShopLink(shop.Slug),
            CampaignCta.Product when ctaProductId is { } productId => _links.BuildProductLink(shop.Slug, productId),
            _ => null,
        };

        // A campaign without a resolvable link degrades to the opt-out row only: sending a dead button to thousands of
        // buyers is worse than sending no button at all.
        var ctaText = ctaType switch
        {
            CampaignCta.Product => persian ? "دیدن محصول" : "View product",
            _ => persian ? "ورود به فروشگاه" : "Open shop",
        };

        var actionText = persian ? CampaignPayloads.OptOutButtonFa : CampaignPayloads.OptOutButtonEn;

        var markup = CampaignPayloads.BuildKeyboard(
            ctaUrl is null ? null : ctaText,
            ctaUrl,
            actionText,
            CampaignPayloads.OptOutCallbackData(shop.TenantId));

        return new CampaignMessage(text, markup);
    }
}

/// <summary>Tenant facts the worker needs for every message of a batch; loaded once instead of per recipient.</summary>
public sealed record CampaignShopSnapshot(Guid TenantId, string Slug, string Name, string DefaultLanguage)
{
    /// <summary>The shop's default language decides the header and every button label.</summary>
    public bool IsPersian => !string.Equals(DefaultLanguage, "en", StringComparison.OrdinalIgnoreCase);
}

/// <summary>Ready-to-send campaign message: Bot API HTML plus the inline keyboard JSON.</summary>
public sealed record CampaignMessage(string Html, string ReplyMarkupJson);
