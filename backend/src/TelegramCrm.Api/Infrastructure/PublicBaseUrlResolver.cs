namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Resolves the absolute public origin used in share links and Open Graph tags.
/// </summary>
/// <remarks>
/// The container runs behind two nginx hops, so the request's own <c>Scheme</c>/<c>Host</c> only reflects the
/// inner hop. <c>App:PublicBaseUrl</c> (env <c>PUBLIC_APP_BASE_URL</c>, or the compose <c>App__PublicBaseUrl</c>
/// binding) is authoritative when set; otherwise the forwarded headers are used, and the raw request host is
/// the last resort for a direct local run. The result never carries a trailing slash and never returns a
/// relative value.
/// </remarks>
public static class PublicBaseUrlResolver
{
    public static string Resolve(HttpContext context, IConfiguration configuration)
    {
        var configured = configuration["App:PublicBaseUrl"] ?? configuration["PUBLIC_APP_BASE_URL"];
        if (!string.IsNullOrWhiteSpace(configured))
        {
            return configured.TrimEnd('/');
        }

        var scheme = FirstHeaderValue(context.Request.Headers["X-Forwarded-Proto"]) ?? context.Request.Scheme;
        var host = FirstHeaderValue(context.Request.Headers["X-Forwarded-Host"]) ?? context.Request.Host.Value;
        return $"{scheme}://{host}".TrimEnd('/');
    }

    private static string? FirstHeaderValue(Microsoft.Extensions.Primitives.StringValues values)
    {
        foreach (var value in values)
        {
            var first = value?.Split(',')[0].Trim();
            if (!string.IsNullOrWhiteSpace(first))
            {
                return first;
            }
        }

        return null;
    }
}
