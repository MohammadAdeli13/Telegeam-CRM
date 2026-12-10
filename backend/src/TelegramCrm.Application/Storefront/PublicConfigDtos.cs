namespace TelegramCrm.Application.Storefront;

/// <summary>
/// Anonymous runtime configuration the Mini App web client needs before it has a tenant:
/// the hosting bot identity and the absolute public origin used for share links.
/// </summary>
public sealed record PublicConfigDto(
    string? BotUsername,
    string? MiniAppShortName,
    string? MiniAppBaseLink,
    string PublicBaseUrl);
