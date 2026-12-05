using System.Text.Json;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// W6-8 — the server-side caps on the structured storefront contact block: a hand-written
/// <c>PUT /merchant/settings</c> must not be able to publish more than five support accounts, an invalid
/// handle, an e-mail without <c>@</c>, or a website that is not <c>https://</c>.
/// </summary>
public sealed class UpdateSettingsRequestValidatorTests
{
    private static readonly UpdateSettingsRequestValidator _validator = new();

    [Fact]
    public void Validates_ACompleteAndWellFormedStructuredBlock()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(5)),
            (StorefrontAboutProjection.SupportTelegramKey, JsonString("noor_support")),
            (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989121110001")),
            (StorefrontAboutProjection.SupportEmailKey, JsonString("support@noor.example")),
            (StorefrontAboutProjection.TelegramChannelKey, JsonString("@noor_channel")),
            (StorefrontAboutProjection.InstagramKey, JsonString("noor.gallery")),
            (StorefrontAboutProjection.WebsiteKey, JsonString("https://noor.example")),
            (StorefrontAboutProjection.WorkingHoursKey, JsonString("۹ تا ۱۸")),
            (StorefrontAboutProjection.ShopAddressKey, JsonString("تهران")),
            (StorefrontAboutProjection.StoreBioKey, JsonString("کیف چرمی دست‌ساز")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Rejects_MoreThanFiveSupportAccounts()
    {
        var result = Validate((StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(6)));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("at most 5", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData("bad handle")]
    [InlineData("@")]
    [InlineData("noor support")]
    [InlineData("ab")]
    public void Rejects_AnInvalidSupportAccountHandle(string username)
    {
        var result = Validate((
            StorefrontAboutProjection.SupportTelegramAccountsKey,
            JsonSerializer.Serialize(new[] { new { label = (string?)null, username } })));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("usable Telegram username", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData("noor.example")]
    [InlineData("support at noor")]
    [InlineData("")]
    public void Rejects_AnEmailWithoutAnAtSign(string email)
    {
        var result = Validate((StorefrontAboutProjection.SupportEmailKey, JsonString(email)));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("must contain '@'", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("http://noor.example")]
    [InlineData("noor.example")]
    [InlineData("/relative/path")]
    public void Rejects_AWebsiteThatIsNotHttps(string website)
    {
        var result = Validate((StorefrontAboutProjection.WebsiteKey, JsonString(website)));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("https://", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("bad handle")]
    [InlineData("noor support")]
    public void Rejects_AnInvalidTelegramChannelHandle(string channel)
    {
        var result = Validate((StorefrontAboutProjection.TelegramChannelKey, JsonString(channel)));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("Telegram handle", StringComparison.Ordinal));
    }

    [Fact]
    public void StillRejects_AValueThatIsNotJson()
    {
        var result = Validate((StorefrontAboutProjection.SupportPhoneKey, "not json"));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("valid JSON document", StringComparison.Ordinal));
    }

    private static string AccountsJson(int count) =>
        JsonSerializer.Serialize(Enumerable.Range(1, count)
            .Select(index => new { label = (string?)null, username = $"noor_{index}" }));

    private static string JsonString(string value) => JsonSerializer.Serialize(value);

    private static FluentValidation.Results.ValidationResult Validate(
        params (string Key, string Value)[] settings) =>
        _validator.Validate(new UpdateSettingsRequest(
            settings.Select(setting => new ShopSettingDto(setting.Key, setting.Value)).ToList()));

    private static string Describe(FluentValidation.Results.ValidationResult result) =>
        string.Join(" | ", result.Errors.Select(failure => $"{failure.PropertyName}: {failure.ErrorMessage}"));
}
