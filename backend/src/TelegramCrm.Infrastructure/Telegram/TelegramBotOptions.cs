namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>Configuration for the single platform Telegram Bot and Outbox worker (contract v1.2 §5.8).</summary>
public sealed class TelegramBotOptions
{
    public const string SectionName = "Telegram";

    /// <summary>Bot API token (secret).</summary>
    public string BotToken { get; set; } = string.Empty;

    public string WebhookSecret { get; set; } = string.Empty;

    /// <summary>
    /// Bot API origin every HTTP client must use. Defaults to the public API; the isolated E2E stack overrides
    /// it with <c>TELEGRAM_API_BASE_URL</c> so its mock is reachable (v0.4.0-contract §4.3).
    /// </summary>
    public string ApiBaseUrl { get; set; } = "https://api.telegram.org";

    public string MiniAppBaseUrl { get; set; } = "https://localhost:8080";

    /// <summary>
    /// Bot username without the leading <c>@</c>; forms the Mini App link
    /// <c>https://t.me/{BotUsername}/{MiniAppShortName}</c>. Overridden by
    /// <c>TELEGRAM_BOT_USERNAME</c>.
    /// </summary>
    public string BotUsername { get; set; } = "jarasapp_bot";

    /// <summary>
    /// BotFather <c>short_name</c> of the Mini App. Overridden by
    /// <c>TELEGRAM_MINIAPP_SHORT_NAME</c>.
    /// </summary>
    public string MiniAppShortName { get; set; } = "shop";

    public int OutboxPollingIntervalSeconds { get; set; } = 5;

    public int OutboxBatchSize { get; set; } = 20;

    public int OutboxMaxAttempts { get; set; } = 5;

    /// <summary>
    /// Base backoff between direct-message delivery retries (30 s, 60 s, 120 s, 240 s …). A zero value keeps the
    /// historical retry-on-every-poll behaviour — the test host drives the queue by hand — but production keeps the
    /// default, so a transient Telegram outage no longer burns the whole retry budget (and the claimed «موجود شد»
    /// reminder riding on it) inside one poll window.
    /// </summary>
    public int OutboxRetryBaseDelaySeconds { get; set; } = 30;

    public bool EnableOutboxWorker { get; set; } = true;
}
