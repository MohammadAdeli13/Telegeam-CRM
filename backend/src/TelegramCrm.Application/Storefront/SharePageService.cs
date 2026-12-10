using System.Net;
using System.Text;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Builds the public Open Graph landing page behind <c>/share/s/{slug}</c> (v0.3.0-b7 §1.2).
/// </summary>
/// <remarks>
/// Telegram resolves a shared link by fetching this URL with its own crawler user agent: the response must
/// carry the full OG head and must NOT redirect, otherwise the preview falls back to the bare URL. A real
/// browser/webview gets the same head plus an immediate jump to the Mini App deep link, so the page is
/// useful to both callers from one URL. Every interpolated value is HTML-encoded — the shop name and bio
/// are merchant-authored text.
/// </remarks>
public sealed class SharePageService
{
    public const string DefaultIconPath = "/share/assets/jaras-default.png";
    public const int MaxDescriptionLength = 300;

    private const string _defaultIconFileName = "jaras-default.png";

    private readonly IAppDbContext _db;
    private readonly MiniAppLinkBuilder _links;
    private readonly IFileStorageService _storage;

    public SharePageService(IAppDbContext db, MiniAppLinkBuilder links, IFileStorageService storage)
    {
        _db = db;
        _links = links;
        _storage = storage;
    }

    /// <summary>
    /// Resolves the shop and renders the page, or returns <c>null</c> for an unknown/inactive slug or an
    /// unusable bot configuration (all misses are indistinguishable to the caller).
    /// </summary>
    public async Task<SharePageContent?> BuildAsync(
        string slug,
        string publicBaseUrl,
        bool isCrawler,
        CancellationToken cancellationToken = default)
    {
        var normalized = slug.Trim().ToLowerInvariant();
        var shop = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Slug == normalized && t.IsActive)
            .Select(t => new { t.Id, t.Slug, t.Name, t.DefaultLanguage, t.LogoStoragePath })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (shop is null)
        {
            return null;
        }

        var deepLink = _links.BuildShopLink(shop.Slug);
        if (deepLink is null)
        {
            // A page that cannot send anyone into the Mini App is not a valid share target.
            return null;
        }

        var bio = await _db.ShopSettings
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(s => s.TenantId == shop.Id && s.Key == StorefrontAboutProjection.StoreBioKey)
            .Select(s => s.Value)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var description = Summarize(bio);

        var origin = publicBaseUrl.TrimEnd('/');
        var shareUrl = $"{origin}/share/s/{shop.Slug}";
        var iconUrl = $"{origin}{DefaultIconPath}";
        var imageUrl = string.IsNullOrWhiteSpace(shop.LogoStoragePath)
            ? iconUrl
            : Absolute(_storage.GetPublicUrl(shop.LogoStoragePath!), origin) ?? iconUrl;

        var language = string.Equals(shop.DefaultLanguage, "en", StringComparison.OrdinalIgnoreCase) ? "en" : "fa";
        var html = Render(shop.Name, description, imageUrl, shareUrl, deepLink, language, isCrawler);

        return new SharePageContent(html, shareUrl, shop.Name, imageUrl);
    }

    /// <summary>Resolves the built-in icon file next to the API binary.</summary>
    public static string? ResolveDefaultIconFile()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "Assets", _defaultIconFileName);
        return File.Exists(path) ? path : null;
    }

    private static string Summarize(string? raw)
    {
        var text = DecodeSettingString(raw);
        if (string.IsNullOrWhiteSpace(text))
        {
            return "فروشگاه در تلگرام";
        }

        var collapsed = string.Join(' ', text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return collapsed.Length <= MaxDescriptionLength
            ? collapsed
            : collapsed[..MaxDescriptionLength].TrimEnd() + "…";
    }

    /// <summary>Setting values are jsonb strings, so a stored <c>"text"</c> keeps its quotes.</summary>
    private static string? DecodeSettingString(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var value = raw.Trim();
        if (value.Length >= 2 && value[0] == '"' && value[^1] == '"')
        {
            try
            {
                return System.Text.Json.JsonSerializer.Deserialize<string>(value);
            }
            catch (System.Text.Json.JsonException)
            {
                return value.Trim('"');
            }
        }

        return value;
    }

    private static string? Absolute(string? url, string origin)
    {
        if (string.IsNullOrWhiteSpace(url))
        {
            return null;
        }

        return url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
               url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
            ? url
            : $"{origin}/{url.TrimStart('/')}";
    }

    private static string Render(
        string name,
        string description,
        string imageUrl,
        string shareUrl,
        string deepLink,
        string language,
        bool isCrawler)
    {
        var html = new StringBuilder(2048);
        var title = WebUtility.HtmlEncode(name);
        var desc = WebUtility.HtmlEncode(description);
        var image = WebUtility.HtmlEncode(imageUrl);
        var url = WebUtility.HtmlEncode(shareUrl);
        var link = WebUtility.HtmlEncode(deepLink);
        var cta = language == "en" ? "Open the shop in Telegram" : "ورود به فروشگاه در تلگرام";
        var dir = language == "en" ? "ltr" : "rtl";

        html.Append("<!doctype html><html lang=\"").Append(language).Append("\" dir=\"").Append(dir).Append("\"><head>");
        html.Append("<meta charset=\"utf-8\">");
        html.Append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
        html.Append("<title>").Append(title).Append("</title>");
        html.Append("<meta property=\"og:type\" content=\"website\">");
        html.Append("<meta property=\"og:title\" content=\"").Append(title).Append("\">");
        html.Append("<meta property=\"og:description\" content=\"").Append(desc).Append("\">");
        html.Append("<meta property=\"og:image\" content=\"").Append(image).Append("\">");
        html.Append("<meta property=\"og:image:width\" content=\"512\">");
        html.Append("<meta property=\"og:image:height\" content=\"512\">");
        html.Append("<meta property=\"og:url\" content=\"").Append(url).Append("\">");
        html.Append("<meta property=\"og:site_name\" content=\"").Append(title).Append("\">");
        html.Append("<meta name=\"twitter:card\" content=\"summary_large_image\">");
        html.Append("<meta name=\"twitter:title\" content=\"").Append(title).Append("\">");
        html.Append("<meta name=\"twitter:description\" content=\"").Append(desc).Append("\">");
        html.Append("<meta name=\"twitter:image\" content=\"").Append(image).Append("\">");

        if (!isCrawler)
        {
            html.Append("<meta http-equiv=\"refresh\" content=\"0;url=").Append(link).Append("\">");
            html.Append("<script>location.replace(")
                .Append(System.Text.Json.JsonSerializer.Serialize(deepLink))
                .Append(");</script>");
        }

        html.Append("</head><body style=\"margin:0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:#0f1116;color:#f5f5f5\">");
        html.Append("<main style=\"min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center\">");
        html.Append("<img src=\"").Append(image).Append("\" alt=\"").Append(title)
            .Append("\" width=\"96\" height=\"96\" style=\"border-radius:20px;object-fit:cover\">");
        html.Append("<h1 style=\"font-size:20px;margin:0\">").Append(title).Append("</h1>");
        html.Append("<p style=\"max-width:34rem;line-height:1.7;margin:0;color:#c9cbd1\">").Append(desc).Append("</p>");
        html.Append("<a href=\"").Append(link)
            .Append("\" style=\"display:inline-flex;min-height:44px;align-items:center;padding:0 20px;border-radius:12px;background:#d4af37;color:#1a1a1a;font-weight:600;text-decoration:none\">")
            .Append(WebUtility.HtmlEncode(cta)).Append("</a>");
        html.Append("</main></body></html>");

        return html.ToString();
    }
}

/// <summary>Rendered share page: full HTML plus the values the caller may want to assert on.</summary>
public sealed record SharePageContent(string Html, string ShareUrl, string ShopName, string ImageUrl);
