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
    [InlineData("Instagram")]
    [InlineData("instagram ")]
    [InlineData(" INSTAGRAM")]
    public void Project_NormalizesTheKeyBeforeThePublicChecks(string rawKey)
    {
        var content = StorefrontAboutProjection.Project(
            Settings((rawKey, JsonString("https://instagram.com/noor"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("instagram", field.Key);
        Assert.Equal("https://instagram.com/noor", field.Value);
    }

    [Fact]
    public void Project_CollapsesCaseVariantsOfTheSameKey_KeepingTheFirstValue()
    {
        var content = StorefrontAboutProjection.Project(
            Settings(
                ("Instagram", JsonString("https://instagram.com/noor")),
                ("instagram ", JsonString("https://instagram.com/other")),
                ("INSTAGRAM", JsonString("https://instagram.com/third"))));

        var field = Assert.Single(content.CustomFields);
        Assert.Equal("instagram", field.Key);
        Assert.Equal("https://instagram.com/noor", field.Value);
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

    private static string JsonString(string value) => JsonSerializer.Serialize(value);

    private static List<KeyValuePair<string, string>> Settings(params (string Key, string Json)[] pairs) =>
        pairs
            .Select(pair => new KeyValuePair<string, string>(pair.Key, pair.Json))
            .ToList();
}
