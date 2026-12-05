using System.Text.Json;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.UnitTests.Storefront;

/// <summary>
/// W3-5 — the storefront «About &amp; Support» projection. Values are merchant-authored <c>jsonb</c>, so the
/// tests pin the client-compatible parsing, the support-handle normalisation, and the filter/truncate/cap rules
/// that keep internal settings and unbounded payloads off the public shop route.
/// </summary>
public sealed class StorefrontAboutProjectionTests
{
    private const string _bio = "کیف چرمی دست‌ساز؛ ارسال از تهران.";

    private static readonly string[] _expectedOrderedCustomKeys = ["delivery.time", "size_guide", "warranty"];

    [Fact]
    public void Project_ParsesTheThreeKnownKeysFromJsonStringValues()
    {
        var settings = Settings(
            (StorefrontAboutProjection.StoreBioKey, JsonString($"  {_bio}  ")),
            (StorefrontAboutProjection.SupportTelegramKey, JsonString("  @noor_support  ")),
            (StorefrontAboutProjection.ShippingNoteKey, JsonString("ارسال ۲ تا ۴ روز کاری")));

        var content = StorefrontAboutProjection.Project(settings);

        Assert.Equal(_bio, content.StoreBio);
        Assert.Equal("noor_support", content.SupportTelegram);
        Assert.Equal("ارسال ۲ تا ۴ روز کاری", content.ShippingNote);
        Assert.Empty(content.CustomFields);
    }

    [Fact]
    public void Project_WithEmptySettings_ReturnsNullsAndAnEmptyArray()
    {
        var content = StorefrontAboutProjection.Project([]);

        Assert.Null(content.StoreBio);
        Assert.Null(content.SupportTelegram);
        Assert.Null(content.ShippingNote);
        Assert.Empty(content.CustomFields);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("\"   \"")]
    public void Project_WithNullRootOrBlankText_ReturnsNulls(string json)
    {
        var settings = Settings(
            (StorefrontAboutProjection.StoreBioKey, json),
            (StorefrontAboutProjection.SupportTelegramKey, json),
            (StorefrontAboutProjection.ShippingNoteKey, json));

        var content = StorefrontAboutProjection.Project(settings);

        Assert.Null(content.StoreBio);
        Assert.Null(content.SupportTelegram);
        Assert.Null(content.ShippingNote);
        Assert.Empty(content.CustomFields);
    }

    [Fact]
    public void Project_WithStructuredJson_KeepsTheRawText()
    {
        // Mirrors the client: only a JSON string is unwrapped, every other document is shown as raw JSON text.
        var settings = Settings(
            (StorefrontAboutProjection.StoreBioKey, "{\"fa\":\"متن\",\"en\":\"text\"}"),
            (StorefrontAboutProjection.ShippingNoteKey, "42"),
            (StorefrontAboutProjection.SupportTelegramKey, "12345"));

        var content = StorefrontAboutProjection.Project(settings);

        Assert.Equal("{\"fa\":\"متن\",\"en\":\"text\"}", content.StoreBio);
        Assert.Equal("42", content.ShippingNote);
        Assert.Null(content.SupportTelegram);
    }

    [Fact]
    public void Project_WithNonJsonText_ReturnsTheRawString()
    {
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.StoreBioKey, "متن ساده بدون JSON")));

        Assert.Equal("متن ساده بدون JSON", content.StoreBio);
    }

    [Fact]
    public void Project_ExposesASafeCustomField()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.StoreBioKey, JsonString(_bio)),
                ("warranty", JsonString("  ۱۲ ماه گارانتی  ")),
                ("size_guide", JsonString("S / M / L")),
                ("delivery.time", JsonString("۹ تا ۱۲"))));

        Assert.Equal(
            _expectedOrderedCustomKeys,
            content.CustomFields.Select(f => f.Key));
        Assert.Equal("۱۲ ماه گارانتی", content.CustomFields[2].Value);
    }

    [Theory]
    [InlineData("@bad handle")]
    [InlineData("javascript:alert(1)")]
    [InlineData("@@noor_support")]
    [InlineData("ab")]
    [InlineData("@noor-support")]
    [InlineData("noor support")]
    [InlineData("")]
    [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    public void Project_WithAnInvalidSupportHandle_ReturnsNull(string rawHandle)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportTelegramKey, JsonString(rawHandle))));

        Assert.Null(content.SupportTelegram);
        Assert.DoesNotContain(content.CustomFields, f => f.Value == rawHandle);
    }

    [Fact]
    public void Project_StripsExactlyOneLeadingAtSign()
    {
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportTelegramKey, JsonString("@Noor_Support1"))));

        Assert.Equal("Noor_Support1", content.SupportTelegram);
    }

    [Fact]
    public void Project_DropsReservedAndMalformedCustomKeys()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("_internal", JsonString("hidden")),
                ("secret_note", JsonString("hidden")),
                ("internal.notes", JsonString("hidden")),
                ("api_key", JsonString("hidden")),
                ("password_hint", JsonString("hidden")),
                ("token_bucket", JsonString("hidden")),
                ("UPPER CASE", JsonString("hidden")),
                ("has space", JsonString("hidden")),
                ("warranty", JsonString("visible"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
        Assert.Equal("visible", content.CustomFields[0].Value);
    }

    [Theory]
    [InlineData("Warranty")]
    [InlineData("warranty ")]
    [InlineData(" WARRANTY")]
    public void Project_NormalizesTheKeyBeforeThePublicChecks(string rawKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((rawKey, JsonString("۱۲ ماه گارانتی"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("warranty", field.Key);
        Assert.Equal("۱۲ ماه گارانتی", field.Value);
    }

    [Fact]
    public void Project_CollapsesCaseVariantsOfTheSameKey_KeepingTheFirstValue()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("Warranty", JsonString("۱۲ ماه")),
                ("warranty ", JsonString("۶ ماه")),
                ("WARRANTY", JsonString("۳ ماه"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("warranty", field.Key);
        Assert.Equal("۱۲ ماه", field.Value);
    }

    [Fact]
    public void Project_NormalizesKnownKeys_SoACaseVariantStillMapsToTheKnownField()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("Store_Bio ", JsonString(_bio)),
                ("SUPPORT_TELEGRAM", JsonString("@noor_support"))));

        Assert.Equal(_bio, content.StoreBio);
        Assert.Equal("noor_support", content.SupportTelegram);
        Assert.Empty(content.CustomFields);
    }

    [Theory]
    [InlineData(" SECRET_note")]
    [InlineData("Internal.Notes")]
    [InlineData("API_KEY")]
    public void Project_StillDropsReservedKeys_AfterNormalization(string rawKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((rawKey, JsonString("hidden")), ("warranty", JsonString("visible"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
    }

    [Fact]
    public void Project_TruncatesALongCustomValueTo300Characters_WithoutSplittingSurrogates()
    {
        var longValue = new string('x', 400);
        var emojiValue = string.Concat(Enumerable.Repeat("😀", 400));

        var content = StorefrontAboutProjection.Project(
            Settings(("warranty", JsonString(longValue)), ("mood", JsonString(emojiValue))));

        var warranty = Assert.Single(content.CustomFields, f => f.Key == "warranty");
        Assert.Equal(300, warranty.Value.Length);
        Assert.Equal(new string('x', 300), warranty.Value);

        var mood = Assert.Single(content.CustomFields, f => f.Key == "mood");
        Assert.Equal(300, mood.Value.Length);
        Assert.False(char.IsHighSurrogate(mood.Value[^1]));
    }

    [Fact]
    public void Project_DropsEmptyCustomValues_AndKeepsCustomFieldsOutOfTheKnownKeys()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("warranty", JsonString("   ")),
                ("mood", "null"),
                (StorefrontAboutProjection.StoreBioKey, JsonString(_bio))));

        Assert.Empty(content.CustomFields);
        Assert.Equal(_bio, content.StoreBio);
    }

    [Fact]
    public void Project_CapsCustomFieldsAt20Entries_OrderedByKeyOrdinal()
    {
        var settings = Settings(
            (StorefrontAboutProjection.StoreBioKey, JsonString(_bio)));
        settings.AddRange(Enumerable.Range(1, 25)
            .Select(i => new KeyValuePair<string, string>($"custom-{i:00}", JsonString($"value {i}"))));

        var content = StorefrontAboutProjection.Project(settings);

        Assert.Equal(20, content.CustomFields.Count);
        Assert.Equal("custom-01", content.CustomFields[0].Key);
        Assert.Equal("custom-20", content.CustomFields[^1].Key);
        Assert.Equal("value 20", content.CustomFields[^1].Value);
    }

    [Fact]
    public void Project_CapsTheBioAndShippingNoteAt2000Characters()
    {
        var longBio = new string('b', 5000);
        var longNote = new string('n', 5000);

        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.StoreBioKey, JsonString(longBio)),
                (StorefrontAboutProjection.ShippingNoteKey, JsonString(longNote))));

        Assert.Equal(2000, content.StoreBio!.Length);
        Assert.Equal(new string('b', 2000), content.StoreBio);
        Assert.Equal(2000, content.ShippingNote!.Length);
        Assert.Equal(new string('n', 2000), content.ShippingNote);
    }

    [Fact]
    public void Project_TruncatesTheBioAndShippingNoteWithoutSplittingSurrogates()
    {
        // One leading ASCII char puts a high surrogate exactly at the 2000-character cut, so a
        // naive slice would end on half an emoji.
        var bio = "a" + string.Concat(Enumerable.Repeat("😀", 5000));
        var note = "a" + string.Concat(Enumerable.Repeat("😀", 5000));

        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.StoreBioKey, JsonString(bio)),
                (StorefrontAboutProjection.ShippingNoteKey, JsonString(note))));

        Assert.Equal(StorefrontAboutProjection.MaxLongTextLength - 1, content.StoreBio!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxLongTextLength - 1, content.ShippingNote!.Length);
        Assert.False(char.IsHighSurrogate(content.StoreBio[^1]));
        Assert.False(char.IsHighSurrogate(content.ShippingNote[^1]));
    }

    // -----------------------------------------------------------------------
    // W6-8 — support accounts and the structured contact channels
    // -----------------------------------------------------------------------

    [Fact]
    public void Project_ReadsTheWholeStructuredContactBlock()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(
                    (null, "noor_support"),
                    ("فنی", "noor_tech"))),
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989121110001")),
                (StorefrontAboutProjection.SupportEmailKey, JsonString("support@noor.example")),
                (StorefrontAboutProjection.TelegramChannelKey, JsonString("@noor_channel")),
                (StorefrontAboutProjection.InstagramKey, JsonString("noor.gallery")),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://noor.example")),
                (StorefrontAboutProjection.WorkingHoursKey, JsonString("شنبه تا پنجشنبه ۹ تا ۱۸")),
                (StorefrontAboutProjection.ShopAddressKey, JsonString("تهران، خیابان ولی‌عصر"))));

        Assert.Equal(["noor_support", "noor_tech"], content.SupportTelegramAccounts.Select(a => a.Username));
        Assert.Equal("فنی", content.SupportTelegramAccounts[1].Label);
        Assert.Null(content.SupportTelegramAccounts[0].Label);
        Assert.Equal("+989121110001", content.SupportPhone);
        Assert.Equal("support@noor.example", content.SupportEmail);
        Assert.Equal("noor_channel", content.TelegramChannel);
        Assert.Equal("noor.gallery", content.Instagram);
        Assert.Equal("https://noor.example", content.Website);
        Assert.Equal("شنبه تا پنجشنبه ۹ تا ۱۸", content.WorkingHours);
        Assert.Equal("تهران، خیابان ولی‌عصر", content.ShopAddress);
        Assert.Empty(content.CustomFields);
    }

    [Fact]
    public void Project_MirrorsTheFirstAccountIntoTheLegacyScalar_WhenTheScalarIsAbsent()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(
                    (null, "noor_support"),
                    (null, "noor_tech")))));

        Assert.Equal("noor_support", content.SupportTelegram);
        Assert.Equal(2, content.SupportTelegramAccounts.Count);
    }

    [Fact]
    public void Project_PrefersTheValidLegacyScalar_WhenBothFormsArePresent()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramKey, JsonString("@noor_support")),
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson((null, "noor_other")))));

        Assert.Equal("noor_support", content.SupportTelegram);
        Assert.Equal("noor_other", Assert.Single(content.SupportTelegramAccounts).Username);
    }

    [Fact]
    public void Project_FallsBackToTheLegacyScalar_WhenTheAccountArrayIsEmpty()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramKey, JsonString("@noor_support")),
                (StorefrontAboutProjection.SupportTelegramAccountsKey, "[]")));

        var account = Assert.Single(content.SupportTelegramAccounts);
        Assert.Null(account.Label);
        Assert.Equal("noor_support", account.Username);
        Assert.Equal("noor_support", content.SupportTelegram);
    }

    [Fact]
    public void Project_CapsSupportAccountsAtFive_KeepingTheFirstFiveValidOnes()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(
                    (null, "noor_1"),
                    (null, "noor_2"),
                    (null, "noor_3"),
                    (null, "noor_4"),
                    (null, "noor_5"),
                    (null, "noor_6"),
                    (null, "noor_7")))));

        Assert.Equal(5, content.SupportTelegramAccounts.Count);
        Assert.Equal("noor_5", content.SupportTelegramAccounts[^1].Username);
        Assert.Equal("noor_1", content.SupportTelegram);
    }

    [Fact]
    public void Project_DropsInvalidAndDuplicateSupportAccounts()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(
                    (null, "noor_support"),
                    (null, "bad handle"),
                    (null, "@noor_support"),
                    ("", "Noor_Support"),
                    (null, "noor_tech")))));

        Assert.Equal(["noor_support", "noor_tech"], content.SupportTelegramAccounts.Select(a => a.Username));
    }

    [Fact]
    public void Project_NormalizesAccountHandleShapes_AndTrimsAndCapsTheLabel()
    {
        var longLabel = new string('ل', 60);

        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson(
                    ("  فنی  ", "@noor_support"),
                    (null, "t.me/noor_tech"),
                    (null, "https://t.me/noor_sales"),
                    (longLabel, "noor_admin")))));

        Assert.Equal(["noor_support", "noor_tech", "noor_sales", "noor_admin"], content.SupportTelegramAccounts.Select(a => a.Username));
        Assert.Equal("فنی", content.SupportTelegramAccounts[0].Label);
        Assert.Null(content.SupportTelegramAccounts[1].Label);
        Assert.Equal(StorefrontAboutProjection.MaxSupportAccountLabelLength, content.SupportTelegramAccounts[3].Label!.Length);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("{\"accounts\":[]}")]
    [InlineData("\"garbage\"")]
    [InlineData("42")]
    public void Project_WithUnusableAccountJson_ExposesNoAccountsAndDoesNotThrow(string raw)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportTelegramAccountsKey, raw)));

        Assert.Empty(content.SupportTelegramAccounts);
        Assert.Null(content.SupportTelegram);
    }

    [Fact]
    public void Project_AcceptsTheAccountArrayStoredAsAJsonString()
    {
        var stored = JsonString(JsonSerializer.Serialize(new[] { new { label = "فنی", username = "noor_support" } }));

        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportTelegramAccountsKey, stored)));

        var account = Assert.Single(content.SupportTelegramAccounts);
        Assert.Equal("noor_support", account.Username);
        Assert.Equal("فنی", account.Label);
    }

    [Fact]
    public void Project_DoesNotRepeatTheStructuredKeysInCustomFields()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportTelegramKey, JsonString("noor_support")),
                (StorefrontAboutProjection.SupportTelegramAccountsKey, AccountsJson((null, "noor_support"))),
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989121110001")),
                (StorefrontAboutProjection.SupportEmailKey, JsonString("support@noor.example")),
                (StorefrontAboutProjection.TelegramChannelKey, JsonString("noor_channel")),
                (StorefrontAboutProjection.InstagramKey, JsonString("noor.gallery")),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://noor.example")),
                (StorefrontAboutProjection.WorkingHoursKey, JsonString("۹ تا ۱۸")),
                (StorefrontAboutProjection.ShopAddressKey, JsonString("تهران")),
                ("warranty", JsonString("۱۲ ماه"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
    }

    [Theory]
    [InlineData("http://noor.example")]
    [InlineData("noor.example")]
    [InlineData("javascript:alert(1)")]
    [InlineData("https://")]
    public void Project_RejectsAWebsiteThatIsNotAnAbsoluteHttpsUrl(string raw)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.WebsiteKey, JsonString(raw))));

        Assert.Null(content.Website);
        Assert.DoesNotContain(content.CustomFields, f => f.Value == raw);
    }

    [Fact]
    public void Project_TruncatesEveryStructuredContactFieldToItsCap()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhoneKey, JsonString(new string('1', 60))),
                (StorefrontAboutProjection.SupportEmailKey, JsonString(new string('e', 400))),
                (StorefrontAboutProjection.InstagramKey, JsonString(new string('i', 200))),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://" + new string('w', 400))),
                (StorefrontAboutProjection.WorkingHoursKey, JsonString(new string('h', 400))),
                (StorefrontAboutProjection.ShopAddressKey, JsonString(new string('a', 400)))));

        Assert.Equal(StorefrontAboutProjection.MaxSupportPhoneLength, content.SupportPhone!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxSupportEmailLength, content.SupportEmail!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxInstagramLength, content.Instagram!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxWebsiteLength, content.Website!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxWorkingHoursLength, content.WorkingHours!.Length);
        Assert.Equal(StorefrontAboutProjection.MaxShopAddressLength, content.ShopAddress!.Length);
    }

    private static string AccountsJson(params (string? Label, string Username)[] accounts) =>
        JsonSerializer.Serialize(accounts.Select(account => new { label = account.Label, username = account.Username }));

    private static string JsonString(string value) => JsonSerializer.Serialize(value);

    private static List<KeyValuePair<string, string>> Settings(params (string Key, string Json)[] pairs) =>
        pairs
            .Select(pair => new KeyValuePair<string, string>(pair.Key, pair.Json))
            .ToList();
}
