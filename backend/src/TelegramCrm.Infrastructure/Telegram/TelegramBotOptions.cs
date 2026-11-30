namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>Configuration for the single platform Telegram Bot and Outbox worker (contract v1.2 §5.8).</summary>
public sealed class TelegramBotOptions
{
    public const string SectionName = "Telegram";

    /// <summary>Bot API token (secret).</summary>
    public string BotToken { get; set; } = string.Empty;

    public string WebhookSecret { get; set; } = string.Empty;

    public string MiniAppBaseUrl { get; set; } = "https://localhost:8080";

    /// <summary>
    /// Bot username without the leading <c>@</c>; forms the Mini App link
    /// <c>https://t.me/{BotUsername}/{MiniAppShortName}</c>. Overridden by
    /// <c>TELEGRAM_BOT_USERNAME</c>.
    /// </summary>
    public string BotUsername { get; set; } = "Tlgrm_CRM_bot";

    /// <summary>
    /// BotFather <c>short_name</c> of the Mini App. Overridden by
    /// <c>TELEGRAM_MINIAPP_SHORT_NAME</c>.
    /// </summary>
    public string MiniAppShortName { get; set; } = "SHOP";

    public int OutboxPollingIntervalSeconds { get; set; } = 5;

    public int OutboxBatchSize { get; set; } = 20;

    public int OutboxMaxAttempts { get; set; } = 5;

    public bool EnableOutboxWorker { get; set; } = true;
}
