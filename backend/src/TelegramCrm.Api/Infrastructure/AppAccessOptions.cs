namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Access posture of the HTTP surface (ADR-0003 §3.1).
/// </summary>
/// <remarks>
/// Bound from <c>AppAccess:EnforceTelegramMiniAppOnly</c>, with <c>APP_ENFORCE_TMA_ONLY</c> as the
/// deployment override. Defaults to <c>false</c> so local tooling and the existing test suite keep
/// working; production sets it to <c>true</c>.
/// </remarks>
public sealed class AppAccessOptions
{
    public const string SectionName = "AppAccess";

    /// <summary>Environment variable that overrides <see cref="EnforceTelegramMiniAppOnly"/>.</summary>
    public const string EnforceEnvironmentVariable = "APP_ENFORCE_TMA_ONLY";

    public bool EnforceTelegramMiniAppOnly { get; set; }
}
