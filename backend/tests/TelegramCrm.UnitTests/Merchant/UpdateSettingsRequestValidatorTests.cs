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

    // -----------------------------------------------------------------------
    // W7-1 — multi-value contact channels (stored as JSON string arrays)
    // -----------------------------------------------------------------------

    [Fact]
    public void Validates_FiveValuesOnEveryContactListKey()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportPhonesKey, JsonArray("+989120000001", "+989120000002", "+989120000003", "+989120000004", "+989120000005")),
            (StorefrontAboutProjection.SupportEmailsKey, JsonArray("a@noor.example", "b@noor.example", "c@noor.example", "d@noor.example", "e@noor.example")),
            (StorefrontAboutProjection.TelegramChannelsKey, JsonArray("@noor_1", "@noor_2", "@noor_3", "@noor_4", "@noor_5")),
            (StorefrontAboutProjection.InstagramProfilesKey, JsonArray("noor_1", "noor_2", "noor_3", "noor_4", "noor_5")),
            (StorefrontAboutProjection.WebsitesKey, JsonArray(
                "https://a.noor.example", "https://b.noor.example", "https://c.noor.example", "https://d.noor.example", "https://e.noor.example")),
            (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989120000001")),
            (StorefrontAboutProjection.WebsiteKey, JsonString("https://noor.example")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Validates_AnEmptyArray_AsAClearedChannel()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportPhonesKey, "[]"),
            (StorefrontAboutProjection.SupportEmailsKey, "[]"),
            (StorefrontAboutProjection.TelegramChannelsKey, "[]"),
            (StorefrontAboutProjection.InstagramProfilesKey, "[]"),
            (StorefrontAboutProjection.WebsitesKey, "[]"));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Validates_BlankRows_SoAFreshlyAddedFieldIsNotRejected()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportPhonesKey, JsonArray("+989120000001", "", "   ")),
            (StorefrontAboutProjection.SupportEmailsKey, JsonArray("a@noor.example", "")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Theory]
    [InlineData("\"+989120000001\"")]
    [InlineData("{\"value\":\"+989120000001\"}")]
    [InlineData("42")]
    public void Rejects_ANonArrayDocument(string value)
    {
        var result = Validate((StorefrontAboutProjection.SupportPhonesKey, value));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("JSON array of strings", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("[42]")]
    [InlineData("[\"+989120000001\",{\"phone\":\"+989120000002\"}]")]
    [InlineData("[null]")]
    public void Rejects_ANonStringEntry(string value)
    {
        var result = Validate((StorefrontAboutProjection.SupportPhonesKey, value));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("JSON array of strings", StringComparison.Ordinal));
    }

    [Fact]
    public void Rejects_MoreThanFiveEntries_OnEveryContactListKey()
    {
        foreach (var (key, entry) in ContactListKeys())
        {
            var result = Validate((key, JsonArray(Enumerable.Repeat(entry, 6).ToArray())));

            Assert.False(result.IsValid);
            Assert.Contains(
                result.Errors,
                failure => failure.ErrorMessage.Contains("at most 5", StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public void Rejects_AnEntryThatIsLongerThanItsChannelCap()
    {
        Assert.Contains(
            Validate((StorefrontAboutProjection.SupportPhonesKey, JsonArray(new string('1', 40)))).Errors,
            failure => failure.ErrorMessage.Contains("characters each", StringComparison.Ordinal));
        Assert.Contains(
            Validate((StorefrontAboutProjection.SupportEmailsKey, JsonArray(new string('e', 300) + "@noor.example"))).Errors,
            failure => failure.ErrorMessage.Contains("characters each", StringComparison.Ordinal));
        Assert.Contains(
            Validate((StorefrontAboutProjection.InstagramProfilesKey, JsonArray(new string('i', 80)))).Errors,
            failure => failure.ErrorMessage.Contains("characters each", StringComparison.Ordinal));
        Assert.Contains(
            Validate((StorefrontAboutProjection.WebsitesKey, JsonArray("https://" + new string('w', 400)))).Errors,
            failure => failure.ErrorMessage.Contains("https://", StringComparison.Ordinal));
    }

    [Fact]
    public void Rejects_AListEntryWithoutAnAtSign()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportEmailsKey, JsonArray("a@noor.example", "no-at-sign")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("must contain '@'", StringComparison.Ordinal));
    }

    [Fact]
    public void Rejects_AWebsiteListEntryThatIsNotHttps()
    {
        var result = Validate(
            (StorefrontAboutProjection.WebsitesKey, JsonArray("https://noor.example", "http://noor.example")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("https://", StringComparison.Ordinal));
    }

    [Fact]
    public void Rejects_AnInvalidTelegramChannelListEntry()
    {
        var result = Validate(
            (StorefrontAboutProjection.TelegramChannelsKey, JsonArray("@noor_news", "bad handle")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("valid Telegram handles", StringComparison.Ordinal));
    }

    // -----------------------------------------------------------------------
    // W8-7 — custom-field NAMES: trimmed, at most 64 characters, no control chars
    // -----------------------------------------------------------------------

    [Theory]
    [InlineData("راهنمای سایز")]
    [InlineData("Size Guide")]
    [InlineData("گارانتی ویژه")]
    [InlineData("  Warranty  ")]
    public void Accepts_APrintableName(string key)
    {
        var result = Validate((key, JsonString("m")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Accepts_AKeyThatReachesExactly64Characters_AfterTrimming()
    {
        var key = "   " + new string('ک', StorefrontAboutProjection.MaxCustomFieldKeyLength) + "   ";

        var result = Validate((key, JsonString("m")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(5)]
    public void Rejects_AKeyLongerThanTheCap_AfterTrimming(int padding)
    {
        var key = new string(' ', padding)
            + new string('ک', StorefrontAboutProjection.MaxCustomFieldKeyLength + 1)
            + new string(' ', padding);

        var result = Validate((key, JsonString("m")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("at most 64 characters after trimming", StringComparison.Ordinal));
    }

    [Fact]
    public void Rejects_AKeyWhosePaddingWouldNotFitTheColumn()
    {
        // 128 characters, of which only 8 survive the trim: the name is legal but the row would not fit.
        var key = new string(' ', 120) + "warranty";

        var result = Validate((key, JsonString("m")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("including surrounding spaces", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\u00A0\u2003")]
    public void Rejects_AnEmptyKey(string key)
    {
        var result = Validate((key, JsonString("m")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("must not be empty", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("a\u0001b")]
    [InlineData("nul\u0000")]
    [InlineData("del\u007F")]
    [InlineData("tab\tinside")]
    public void Rejects_AKeyWithAControlCharacter(string key)
    {
        var result = Validate((key, JsonString("m")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("control characters", StringComparison.Ordinal));
    }

    [Fact]
    public void StillRejects_DuplicateKeys()
    {
        var result = Validate(("warranty", JsonString("۱۲ ماه")), ("warranty", JsonString("۶ ماه")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("must be unique", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("warranty", " warranty ")]
    [InlineData(" Warranty", "Warranty ")]
    public void StillRejects_ADuplicateThatOnlyDiffersBySurroundingSpace(string first, string second)
    {
        var result = Validate((first, JsonString("۱۲ ماه")), (second, JsonString("۶ ماه")));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.ErrorMessage.Contains("must be unique", StringComparison.Ordinal));
    }

    [Fact]
    public void StillAccepts_NamesThatStayDifferentAfterTrimming()
    {
        var result = Validate(
            ("Warranty", JsonString("۱۲ ماه")),
            ("warranty", JsonString("۶ ماه")),
            ("  Size Guide  ", JsonString("S / M / L")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void StillAccepts_TheExistingInternalAndReservedKeys()
    {
        var result = Validate(
            (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(1)),
            (StorefrontAboutProjection.SupportPhonesKey, JsonArray("+989****0001")),
            (StorefrontAboutProjection.StoreBioKey, JsonString("کیف چرمی")),
            ("card_number", JsonString("6037-9975-0000-0000")),
            ("_internal", JsonString("hidden")),
            ("secret_note", JsonString("hidden")),
            ("internal.notes", JsonString("hidden")));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void TheEntireInternalVocabulary_FitsInsideTheCap_SoNoSpecialCasingIsNeeded()
    {
        Assert.All(
            StorefrontAboutProjection.ConsumedKeys,
            key => Assert.True(
                key.Length <= StorefrontAboutProjection.MaxCustomFieldKeyLength,
                $"{key} is longer than the custom-field name cap."));
    }

    private static IEnumerable<(string Key, string ValidEntry)> ContactListKeys()
    {
        yield return (StorefrontAboutProjection.SupportPhonesKey, "+989120000001");
        yield return (StorefrontAboutProjection.SupportEmailsKey, "a@noor.example");
        yield return (StorefrontAboutProjection.TelegramChannelsKey, "@noor_news");
        yield return (StorefrontAboutProjection.InstagramProfilesKey, "noor.gallery");
        yield return (StorefrontAboutProjection.WebsitesKey, "https://noor.example");
    }

    private static string JsonArray(params string[] values) => JsonSerializer.Serialize(values);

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
