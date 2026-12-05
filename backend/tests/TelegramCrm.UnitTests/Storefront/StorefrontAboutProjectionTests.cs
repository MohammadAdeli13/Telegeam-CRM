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
                (new string('x', StorefrontAboutProjection.MaxCustomFieldKeyLength + 1), JsonString("hidden")),
                ("a\u0001b", JsonString("hidden")),
                ("   ", JsonString("hidden")),
                ("warranty", JsonString("visible"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
        Assert.Equal("visible", content.CustomFields[0].Value);
    }

    [Theory]
    [InlineData("Warranty ", "Warranty")]
    [InlineData(" WARRANTY", "WARRANTY")]
    [InlineData("  size_guide  ", "size_guide")]
    public void Project_TrimsTheKeyAndPublishesItVerbatim(string rawKey, string expectedKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((rawKey, JsonString("۱۲ ماه گارانتی"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal(expectedKey, field.Key);
        Assert.Equal("۱۲ ماه گارانتی", field.Value);
    }

    [Fact]
    public void Project_CollapsesIdenticalKeysAfterTrim_KeepingTheFirstValue()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("warranty", JsonString("۱۲ ماه")),
                (" warranty ", JsonString("۶ ماه")),
                ("warranty", JsonString("۳ ماه"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("warranty", field.Key);
        Assert.Equal("۱۲ ماه", field.Value);
    }

    // -----------------------------------------------------------------------
    // W8-7 — custom-field NAMES: any printable character, published verbatim
    // -----------------------------------------------------------------------

    [Fact]
    public void Project_PublishesAPersianKeyWithASpaceVerbatim()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(("راهنمای سایز", JsonString("S / M / L"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("راهنمای سایز", field.Key);
        Assert.Equal("S / M / L", field.Value);
    }

    [Fact]
    public void Project_PublishesLatinAndPersianKeysWithSpaces_AndKeepsTheOrdinalOrder()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("Size Guide", JsonString("S / M / L")),
                ("گارانتی ویژه", JsonString("۲۴ ماه")),
                ("  Warranty  ", JsonString("۱۲ ماه"))));

        // Ordinal over the verbatim keys: 'S' < 'W' < 'گ'.
        Assert.Equal(
            ["Size Guide", "Warranty", "گارانتی ویژه"],
            content.CustomFields.Select(f => f.Key));
        Assert.Equal("۱۲ ماه", content.CustomFields[1].Value);
    }

    [Fact]
    public void Project_PublishesAKeyOfExactlyTheCap_AndDropsOneCharacterMore()
    {
        var exactlyAtCap = new string('ک', StorefrontAboutProjection.MaxCustomFieldKeyLength);
        var oneOverCap = new string('ک', StorefrontAboutProjection.MaxCustomFieldKeyLength + 1);

        var content = StorefrontAboutProjection.Project(
            Settings(
                (exactlyAtCap, JsonString("at cap")),
                (oneOverCap, JsonString("over cap"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal(exactlyAtCap, field.Key);
        Assert.Equal("at cap", field.Value);
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("a\u0001b")]
    [InlineData("bell\u0007")]
    [InlineData("del\u007F")]
    [InlineData("tab\tinside")]
    public void Project_DropsBlankAndControlCharacterKeys(string rawKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((rawKey, JsonString("hidden")), ("warranty", JsonString("visible"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
    }

    [Fact]
    public void Project_PublishesADuplicateCustomKeyOnce_KeepingTheFirstValue()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("راهنمای سایز", JsonString("اول")),
                (" راهنمای سایز ", JsonString("دوم"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("راهنمای سایز", field.Key);
        Assert.Equal("اول", field.Value);
    }

    [Fact]
    public void Project_KeepsCaseVariantsAsDistinctCustomKeys_BecauseTheNameIsVerbatim()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("Warranty", JsonString("۱۲ ماه")),
                ("warranty", JsonString("۶ ماه"))));

        Assert.Equal(["Warranty", "warranty"], content.CustomFields.Select(f => f.Key));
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

    [Theory]
    [InlineData("support_telegram")]
    [InlineData(" SUPPORT_TELEGRAM ")]
    [InlineData("Shop_Address")]
    [InlineData("Store_Bio")]
    public void Project_StillDropsAConsumedKey_EvenWhenTheNameStaysVerbatim(string consumedKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (consumedKey, JsonString("noor_support")),
                ("warranty", JsonString("visible"))));

        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
        Assert.DoesNotContain(consumedKey, content.CustomFields.Select(f => f.Key));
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

    // -----------------------------------------------------------------------
    // W7-1 — multi-value contact channels (no migration: JSON string arrays)
    // -----------------------------------------------------------------------

    [Fact]
    public void Project_ReadsTheFiveContactLists_AndTheScalarMirrorsItemOne()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989120000009")),
                (StorefrontAboutProjection.SupportPhonesKey, JsonArray("+989120000001", "+989120000002")),
                (StorefrontAboutProjection.SupportEmailKey, JsonString("old@noor.example")),
                (StorefrontAboutProjection.SupportEmailsKey, JsonArray("a@noor.example", "b@noor.example")),
                (StorefrontAboutProjection.TelegramChannelKey, JsonString("@old_channel")),
                (StorefrontAboutProjection.TelegramChannelsKey, JsonArray("@noor_news", "t.me/noor_shop")),
                (StorefrontAboutProjection.InstagramKey, JsonString("old.gallery")),
                (StorefrontAboutProjection.InstagramProfilesKey, JsonArray("noor.gallery", "noor.store")),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://old.noor.example")),
                (StorefrontAboutProjection.WebsitesKey, JsonArray("https://noor.example", "https://shop.noor.example"))));

        Assert.Equal(["+989120000001", "+989120000002"], content.SupportPhones);
        Assert.Equal(["a@noor.example", "b@noor.example"], content.SupportEmails);
        Assert.Equal(["noor_news", "noor_shop"], content.TelegramChannels);
        Assert.Equal(["noor.gallery", "noor.store"], content.Instagrams);
        Assert.Equal(["https://noor.example", "https://shop.noor.example"], content.Websites);

        // The list is authoritative; the legacy scalar is re-pointed at item 1 instead of keeping a stale value.
        Assert.Equal("+989120000001", content.SupportPhone);
        Assert.Equal("a@noor.example", content.SupportEmail);
        Assert.Equal("noor_news", content.TelegramChannel);
        Assert.Equal("noor.gallery", content.Instagram);
        Assert.Equal("https://noor.example", content.Website);
        Assert.Empty(content.CustomFields);
    }

    [Fact]
    public void Project_WithOnlyTheLegacyScalars_ReturnsOneItemLists()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989****0001")),
                (StorefrontAboutProjection.SupportEmailKey, JsonString("support@noor.example")),
                (StorefrontAboutProjection.TelegramChannelKey, JsonString("@noor_channel")),
                (StorefrontAboutProjection.InstagramKey, JsonString("noor.gallery")),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://noor.example"))));

        Assert.Equal(["+989****0001"], content.SupportPhones);
        Assert.Equal(["support@noor.example"], content.SupportEmails);
        Assert.Equal(["noor_channel"], content.TelegramChannels);
        Assert.Equal(["noor.gallery"], content.Instagrams);
        Assert.Equal(["https://noor.example"], content.Websites);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("[\"\"]")]
    [InlineData("[\"   \"]")]
    [InlineData("null")]
    [InlineData("\"   \"")]
    public void Project_FallsBackToTheScalar_WhenTheListIsEmptyOrBlank(string emptyListJson)
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989****0001")),
                (StorefrontAboutProjection.SupportPhonesKey, emptyListJson)));

        Assert.Equal(["+989****0001"], content.SupportPhones);
        Assert.Equal("+989****0001", content.SupportPhone);
    }

    [Fact]
    public void Project_WithNoContactSettingsAtAll_ReturnsEmptyListsAndNoInventedValues()
    {
        var content = StorefrontAboutProjection.Project([]);

        Assert.Empty(content.SupportPhones);
        Assert.Empty(content.SupportEmails);
        Assert.Empty(content.TelegramChannels);
        Assert.Empty(content.Instagrams);
        Assert.Empty(content.Websites);
        Assert.Null(content.SupportPhone);
        Assert.Null(content.SupportEmail);
        Assert.Null(content.TelegramChannel);
        Assert.Null(content.Instagram);
        Assert.Null(content.Website);
    }

    [Fact]
    public void Project_DropsBlanksDuplicatesAndUnpublishableEntries_PerChannel()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhonesKey, JsonArray("+989120000001", "  ", "+989120000001")),
                (StorefrontAboutProjection.SupportEmailsKey, JsonArray("A@noor.example", "a@noor.example", "no-at-sign")),
                (StorefrontAboutProjection.TelegramChannelsKey, JsonArray("@noor_news", "bad handle", "noor_news")),
                (StorefrontAboutProjection.InstagramProfilesKey, JsonArray("noor.gallery", "noor.gallery", "noor.store")),
                (StorefrontAboutProjection.WebsitesKey, JsonArray(
                    "https://noor.example", "http://noor.example", "https://", "https://noor.example")),
                (StorefrontAboutProjection.SupportPhoneKey, JsonString("+989120000099")),
                (StorefrontAboutProjection.WebsiteKey, JsonString("https://scalar.noor.example"))));

        Assert.Equal(["+989120000001"], content.SupportPhones);
        Assert.Equal(["A@noor.example"], content.SupportEmails);
        Assert.Equal(["noor_news"], content.TelegramChannels);
        Assert.Equal(["noor.gallery", "noor.store"], content.Instagrams);
        Assert.Equal(["https://noor.example"], content.Websites);

        // A list that lost every entry falls back to its scalar; a list that kept one is authoritative.
        Assert.Equal("+989120000001", content.SupportPhone);
        Assert.Equal("https://noor.example", content.Website);
    }

    [Fact]
    public void Project_DropsAnEntryLongerThanItsChannelCap_InsteadOfTruncatingIt()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhonesKey, JsonArray(new string('1', 60), "+989120000001")),
                (StorefrontAboutProjection.SupportEmailsKey, JsonArray(new string('e', 300) + "@noor.example")),
                (StorefrontAboutProjection.InstagramProfilesKey, JsonArray(new string('i', 200))),
                (StorefrontAboutProjection.WebsitesKey, JsonArray("https://" + new string('w', 400)))));

        Assert.Equal(["+989120000001"], content.SupportPhones);
        Assert.Empty(content.SupportEmails);
        Assert.Empty(content.Instagrams);
        Assert.Empty(content.Websites);
    }

    [Fact]
    public void Project_CapsEachContactListAtFiveEntries_KeepingTheFirstFive()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhonesKey, JsonArray(
                    "+989120000001", "+989120000002", "+989120000003", "+989120000004", "+989120000005", "+989120000006")),
                (StorefrontAboutProjection.InstagramProfilesKey, JsonArray(
                    "noor_1", "noor_2", "noor_3", "noor_4", "noor_5", "noor_6", "noor_7"))));

        Assert.Equal(StorefrontAboutProjection.MaxContactListItems, content.SupportPhones.Count);
        Assert.Equal("+989120000005", content.SupportPhones[^1]);
        Assert.Equal("+989120000001", content.SupportPhone);
        Assert.Equal(5, content.Instagrams.Count);
        Assert.Equal("noor_5", content.Instagrams[^1]);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("{\"phones\":[]}")]
    [InlineData("42")]
    [InlineData("\"garbage\"")]
    public void Project_WithBadJsonOrANonArray_ExposesNoEntriesAndDoesNotThrow(string raw)
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (StorefrontAboutProjection.SupportPhonesKey, raw),
                (StorefrontAboutProjection.WebsitesKey, raw),
                ("warranty", JsonString("۱۲ ماه"))));

        Assert.Empty(content.SupportPhones);
        Assert.Empty(content.Websites);
        Assert.Null(content.SupportPhone);
        Assert.Null(content.Website);
        Assert.Equal(["warranty"], content.CustomFields.Select(f => f.Key));
    }

    [Fact]
    public void Project_AcceptsAContactListStoredAsAJsonString()
    {
        var stored = JsonString(JsonArray("+989120000001", "+989120000002"));

        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportPhonesKey, stored)));

        Assert.Equal(["+989120000001", "+989120000002"], content.SupportPhones);
        Assert.Equal("+989120000001", content.SupportPhone);
    }

    [Fact]
    public void Project_DropsABlankFirstEntryAndKeepsTheLaterValues()
    {
        // The first entry of the array is blank, so it is not a value: the list starts at "b" and the scalar
        // mirrors that, instead of publishing an empty contact.
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportPhonesKey, "[\"\",\"b\"]")));

        Assert.Equal(["b"], content.SupportPhones);
        Assert.Equal("b", content.SupportPhone);
    }

    [Fact]
    public void Project_DropsNonStringEntriesFromAContactList()
    {
        // Written literally: JsonArray() serializes strings only and could not express the 1/null/object rows.
        var content = StorefrontAboutProjection.Project(
            Settings((StorefrontAboutProjection.SupportPhonesKey, "[\" ok \", 1, null, {\"x\":1}, \"ok2\"]")));

        Assert.Equal(["ok", "ok2"], content.SupportPhones);
        Assert.Equal("ok", content.SupportPhone);
    }

    [Theory]
    [MemberData(nameof(ConsumedKeyCases))]
    public void Project_DoesNotRepeatAnyConsumedKeyInCustomFields(string consumedKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                (consumedKey, ValidStoredDocumentFor(consumedKey)),
                ("warranty", JsonString("۱۲ ماه"))));

        var customKeys = content.CustomFields.Select(f => f.Key).ToArray();

        Assert.Equal(["warranty"], customKeys);
        Assert.DoesNotContain(consumedKey, customKeys);
    }

    /// <summary>
    /// One case per <see cref="StorefrontAboutProjection.ConsumedKeys"/> entry, so a key added to the projection
    /// without being consumed — or dropped from the guard — fails here instead of leaking to buyers.
    /// </summary>
    public static IEnumerable<object[]> ConsumedKeyCases =>
        StorefrontAboutProjection.ConsumedKeys.Select(key => new object[] { key });

    /// <summary>
    /// A valid stored document for <paramref name="key"/> in the shape the Mini App writes: a JSON array for the
    /// plural/accounts keys, a JSON string for every scalar key. The value itself only has to be publishable —
    /// the guard is about the key being consumed, not about what it renders as.
    /// </summary>
    private static string ValidStoredDocumentFor(string key) => key switch
    {
        StorefrontAboutProjection.SupportTelegramAccountsKey
            or StorefrontAboutProjection.SupportPhonesKey
            or StorefrontAboutProjection.SupportEmailsKey
            or StorefrontAboutProjection.TelegramChannelsKey
            or StorefrontAboutProjection.InstagramProfilesKey
            or StorefrontAboutProjection.WebsitesKey => JsonArray("x"),
        _ => JsonString("x"),
    };

    private static string JsonArray(params string[] values) => JsonSerializer.Serialize(values);

    private static string AccountsJson(params (string? Label, string Username)[] accounts) =>
        JsonSerializer.Serialize(accounts.Select(account => new { label = account.Label, username = account.Username }));

    private static string JsonString(string value) => JsonSerializer.Serialize(value);

    private static List<KeyValuePair<string, string>> Settings(params (string Key, string Json)[] pairs) =>
        pairs
            .Select(pair => new KeyValuePair<string, string>(pair.Key, pair.Json))
            .ToList();
}
