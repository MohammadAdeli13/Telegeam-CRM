using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// W3-5 — the public «About &amp; Support» block of <c>GET /api/v1/storefront/{shopSlug}</c>: the three known
/// settings are unwrapped from their <c>jsonb</c> documents, custom fields are filtered/truncated, an unusable
/// support handle is masked, an empty settings set degrades to nulls plus <c>[]</c>, and no setting row identity
/// leaks into the anonymous response.
/// </summary>
public sealed class StorefrontAboutSettingsTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly string[] _invalidSupportHandles = ["@bad handle", "javascript:alert(1)"];

    private static readonly string[] _expectedCustomKeys = ["size_guide", "warranty"];

    private readonly CrmApiFactory _factory;

    public StorefrontAboutSettingsTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // (a) + (b): all three known keys parsed from JSON-string values, plus one visible custom field.
    [PostgresFact]
    public async Task About_ThreeKnownKeysAndOneCustomField_AreMappedFromJsonStringValues()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93001);

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("  کیف چرمی دست‌ساز؛ ارسال از تهران.  ")),
            ("support_telegram", JsonString("  @noor_support  ")),
            ("shipping_note", JsonString("ارسال ۲ تا ۴ روز کاری")),
            ("warranty", JsonString("۱۲ ماه گارانتی")));

        var shop = await GetShopAsync(merchant.Slug);

        Assert.Equal("کیف چرمی دست‌ساز؛ ارسال از تهران.", shop.StoreBio);
        Assert.Equal("noor_support", shop.SupportTelegram);
        Assert.Equal("ارسال ۲ تا ۴ روز کاری", shop.ShippingNote);

        var custom = Assert.Single(shop.CustomFields);
        Assert.Equal("warranty", custom.Key);
        Assert.Equal("۱۲ ماه گارانتی", custom.Value);
    }

    // (c): a handle that is not a plain Telegram username never reaches the buyer.
    [PostgresFact]
    public async Task About_InvalidSupportHandle_IsNull()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93002);

        foreach (var hostileHandle in _invalidSupportHandles)
        {
            await PutSettingsAsync(
                merchant,
                ("store_bio", JsonString("bio")),
                ("support_telegram", JsonString(hostileHandle)));

            var shop = await GetShopAsync(merchant.Slug);

            Assert.Null(shop.SupportTelegram);
            Assert.Equal("bio", shop.StoreBio);
        }
    }

    // (d): reserved keys stay internal and an over-long value is cut to 300 characters.
    [PostgresFact]
    public async Task About_ReservedCustomKeysAreDropped_AndAnOverlongValueIsTruncated()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93003);
        var overlongValue = new string('x', 400);

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("bio")),
            ("_internal", JsonString("hidden")),
            ("secret_note", JsonString("hidden")),
            ("size_guide", JsonString("S / M / L")),
            ("warranty", JsonString(overlongValue)));

        var shop = await GetShopAsync(merchant.Slug);

        Assert.Equal(_expectedCustomKeys, shop.CustomFields.Select(f => f.Key).ToArray());
        Assert.DoesNotContain(shop.CustomFields, f => f.Key == "_internal" || f.Key.StartsWith("secret", StringComparison.Ordinal));
        Assert.Equal("S / M / L", shop.CustomFields[0].Value);
        Assert.Equal(300, shop.CustomFields[1].Value.Length);
    }

    // W8-7: a Persian (or any printable) custom-field NAME reaches the buyer verbatim, trimmed, while a name
    // carrying a control character is refused by the settings validator up front (400) — it is never stored,
    // so it can never be silently dropped at the projection either.
    [PostgresFact]
    public async Task About_ArbitraryCustomFieldNames_RoundTripVerbatim_AndAKeyWithAControlCharacterIsRejected()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93018);

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("bio")),
            ("Size Guide", JsonString("S / M / L")),
            ("  Warranty  ", JsonString("۱۲ ماه")),
            ("راهنمای سایز", JsonString("S / M / L")),
            ("گارانتی ویژه", JsonString("۲۴ ماه")));

        var (status, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, status);

        var shop = JsonSerializer.Deserialize<ShopDto>(body, _json)!;
        var customKeys = shop.CustomFields.Select(field => field.Key).ToArray();

        // The names are published exactly as the merchant wrote them (trimmed only), ordered by Ordinal.
        Assert.Equal(
            ["Size Guide", "Warranty", "راهنمای سایز", "گارانتی ویژه"],
            customKeys);
        Assert.Equal("۱۲ ماه", shop.CustomFields[1].Value);
        Assert.Equal("۲۴ ماه", shop.CustomFields[3].Value);

        // A control character in the name is a 400 with a message naming the rule.
        var rejected = await merchant.Client.PutAsJsonAsync(
            new Uri("/api/v1/merchant/settings", UriKind.Relative),
            new
            {
                settings = new[] { new { key = "a\u0001b", value = JsonString("hidden") } },
            });

        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.Contains(
            "control characters",
            await rejected.Content.ReadAsStringAsync(),
            StringComparison.OrdinalIgnoreCase);

        // Nothing was written: the whole set is replaced or not at all, and the bad name is nowhere.
        var (_, afterBody) = await GetShopRawAsync(merchant.Slug);
        var after = JsonSerializer.Deserialize<ShopDto>(afterBody, _json)!;
        Assert.Equal(customKeys, after.CustomFields.Select(field => field.Key).ToArray());
        Assert.DoesNotContain(after.CustomFields, field => field.Key.Contains('\u0001'));
    }

    // (e): a brand-new shop has no settings rows at all.
    [PostgresFact]
    public async Task About_ShopWithoutSettings_ReturnsNullsAndAnEmptyCustomFieldArray()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93004);

        var (status, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, status);

        var shop = JsonSerializer.Deserialize<ShopDto>(body, _json)!;

        Assert.Null(shop.StoreBio);
        Assert.Null(shop.SupportTelegram);
        Assert.Null(shop.ShippingNote);
        Assert.Empty(shop.CustomFields);
        Assert.Contains("\"customFields\":[]", body, StringComparison.Ordinal);
    }

    // (f): the anonymous payload carries no ShopSettings row identity or tenant column.
    [PostgresFact]
    public async Task About_ResponseBody_ExposesNoSettingRowIdentityOrTenantColumn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93005);

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("bio")),
            ("warranty", JsonString("۱۲ ماه گارانتی")));

        var rowIds = await LoadSettingRowIdsAsync(merchant.TenantId);
        Assert.Equal(2, rowIds.Count);

        var (status, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, status);

        Assert.Contains("\"storeBio\":\"bio\"", body, StringComparison.Ordinal);
        Assert.Contains("\"warranty\"", body, StringComparison.Ordinal);
        Assert.DoesNotContain("tenantId", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("rowVersion", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("createdAt", body, StringComparison.OrdinalIgnoreCase);

        foreach (var rowId in rowIds)
        {
            Assert.DoesNotContain(rowId.ToString(), body, StringComparison.OrdinalIgnoreCase);
        }
    }

    // W6-8: the structured contact block reaches the anonymous payload field-by-field, with the legacy
    // scalar mirroring the first account, and none of the new keys leaking into customFields.
    [PostgresFact]
    public async Task About_StructuredContactBlock_RoundTripsAndLeaksNoSettingRowIdentity()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93006);

        var accounts = JsonSerializer.Serialize(new object[]
        {
            new { label = "فنی", username = "@noor_support" },
            new { label = (string?)null, username = "https://t.me/noor_tech" },
        });

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("کیف چرمی دست‌ساز")),
            ("support_telegram_accounts", accounts),
            ("support_telegram", JsonString("noor_support")),
            ("support_phone", JsonString("+989120000001")),
            ("support_email", JsonString("support@noor.example")),
            ("telegram_channel", JsonString("@noor_channel")),
            ("instagram", JsonString("noor.gallery")),
            ("website", JsonString("https://noor.example")),
            ("working_hours", JsonString("شنبه تا پنجشنبه ۹ تا ۱۸")),
            ("shop_address", JsonString("تهران، خیابان ولی‌عصر")),
            ("warranty", JsonString("۱۲ ماه")));

        var rowIds = await LoadSettingRowIdsAsync(merchant.TenantId);
        Assert.Equal(11, rowIds.Count);

        var (status, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, status);

        var shop = JsonSerializer.Deserialize<ShopDto>(body, _json)!;

        Assert.Equal(["noor_support", "noor_tech"], shop.SupportTelegramAccounts.Select(a => a.Username).ToArray());
        Assert.Equal("فنی", shop.SupportTelegramAccounts[0].Label);
        Assert.Null(shop.SupportTelegramAccounts[1].Label);
        Assert.Equal("noor_support", shop.SupportTelegram);
        Assert.Equal("+989120000001", shop.SupportPhone);
        Assert.Equal("support@noor.example", shop.SupportEmail);
        Assert.Equal("noor_channel", shop.TelegramChannel);
        Assert.Equal("noor.gallery", shop.Instagram);
        Assert.Equal("https://noor.example", shop.Website);
        Assert.Equal("شنبه تا پنجشنبه ۹ تا ۱۸", shop.WorkingHours);
        Assert.Equal("تهران، خیابان ولی‌عصر", shop.ShopAddress);
        Assert.Equal("warranty", Assert.Single(shop.CustomFields).Key);

        Assert.DoesNotContain("tenantId", body, StringComparison.OrdinalIgnoreCase);
        foreach (var rowId in rowIds)
        {
            Assert.DoesNotContain(rowId.ToString(), body, StringComparison.OrdinalIgnoreCase);
        }
    }

    [PostgresFact]
    public async Task About_MoreThanFiveSupportAccounts_IsRejectedWith400()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93007);

        var accounts = JsonSerializer.Serialize(
            Enumerable.Range(1, 6).Select(index => new { label = (string?)null, username = $"noor_{index}" }));

        var response = await merchant.Client.PutAsJsonAsync(
            new Uri("/api/v1/merchant/settings", UriKind.Relative),
            new
            {
                settings = new[]
                {
                    new { key = "support_telegram_accounts", value = accounts },
                },
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

        // Nothing was written: the whole set is replaced or not at all.
        var (_, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Empty(JsonSerializer.Deserialize<ShopDto>(body, _json)!.SupportTelegramAccounts);
    }

    // W7-1: every contact channel accepts up to five values stored as a JSON string array on the existing
    // ShopSetting key/value table — no schema change — while the legacy scalar keeps mirroring item 1.
    [PostgresFact]
    public async Task About_MultiValueContactChannels_RoundTripThroughShopSettings()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93011);

        await PutSettingsAsync(
            merchant,
            ("store_bio", JsonString("کیف چرمی دست‌ساز")),
            ("support_phone", JsonString("+989120000009")),
            ("support_phones", JsonArray("+989120000001", "+989120000002")),
            ("support_email", JsonString("old@noor.example")),
            ("support_emails", JsonArray("a@noor.example", "b@noor.example")),
            ("telegram_channel", JsonString("@old_channel")),
            ("telegram_channels", JsonArray("@noor_news", "t.me/noor_shop")),
            ("instagram", JsonString("old.gallery")),
            ("instagram_profiles", JsonArray("noor.gallery", "noor.store")),
            ("website", JsonString("https://old.noor.example")),
            ("websites", JsonArray("https://noor.example", "https://shop.noor.example")),
            ("warranty", JsonString("۱۲ ماه")));

        var rowIds = await LoadSettingRowIdsAsync(merchant.TenantId);
        Assert.Equal(12, rowIds.Count);

        var (status, body) = await GetShopRawAsync(merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, status);

        var shop = JsonSerializer.Deserialize<ShopDto>(body, _json)!;

        Assert.Equal(["+989120000001", "+989120000002"], shop.SupportPhones.ToArray());
        Assert.Equal(["a@noor.example", "b@noor.example"], shop.SupportEmails.ToArray());
        Assert.Equal(["noor_news", "noor_shop"], shop.TelegramChannels.ToArray());
        Assert.Equal(["noor.gallery", "noor.store"], shop.Instagrams.ToArray());
        Assert.Equal(["https://noor.example", "https://shop.noor.example"], shop.Websites.ToArray());

        Assert.Equal("+989120000001", shop.SupportPhone);
        Assert.Equal("a@noor.example", shop.SupportEmail);
        Assert.Equal("noor_news", shop.TelegramChannel);
        Assert.Equal("noor.gallery", shop.Instagram);
        Assert.Equal("https://noor.example", shop.Website);

        // The five list keys are consumed settings: they never become custom fields.
        Assert.Equal("warranty", Assert.Single(shop.CustomFields).Key);

        Assert.DoesNotContain("\"support_phones\"", body, StringComparison.Ordinal);
        Assert.DoesNotContain("tenantId", body, StringComparison.OrdinalIgnoreCase);
        foreach (var rowId in rowIds)
        {
            Assert.DoesNotContain(rowId.ToString(), body, StringComparison.OrdinalIgnoreCase);
        }
    }

    [PostgresFact]
    public async Task About_ScalarOnlyContactChannel_ComesBackAsAOneItemList()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93012);

        await PutSettingsAsync(
            merchant,
            ("support_phone", JsonString("+989120000001")),
            ("support_email", JsonString("support@noor.example")),
            ("telegram_channel", JsonString("@noor_channel")),
            ("instagram", JsonString("noor.gallery")),
            ("website", JsonString("https://noor.example")));

        var shop = await GetShopAsync(merchant.Slug);

        Assert.Equal(["+989120000001"], shop.SupportPhones.ToArray());
        Assert.Equal(["support@noor.example"], shop.SupportEmails.ToArray());
        Assert.Equal(["noor_channel"], shop.TelegramChannels.ToArray());
        Assert.Equal(["noor.gallery"], shop.Instagrams.ToArray());
        Assert.Equal(["https://noor.example"], shop.Websites.ToArray());
    }

    // F-3 across a real jsonb round-trip: the plural key is authoritative only when it holds a usable entry, so
    // a list of blanks falls back to the stored scalar instead of publishing an empty contact.
    [PostgresFact]
    public async Task About_PluralKeyWithABlankFirstEntry_FallsBackToTheStoredScalar()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93017);

        await PutSettingsAsync(
            merchant,
            ("support_phone", JsonString("+989****0001")),
            ("support_phones", "[\"\",\"  \"]"));

        var shop = await GetShopAsync(merchant.Slug);

        Assert.Equal(["+989****0001"], shop.SupportPhones.ToArray());
        Assert.Equal("+989****0001", shop.SupportPhone);
    }

    [PostgresFact]
    public async Task About_ContactChannels_AreIsolatedBetweenTenants()
    {
        var tenantA = await MerchantTestClient.CreateAsync(_factory, 93013);
        var tenantB = await MerchantTestClient.CreateAsync(_factory, 93014);

        await PutSettingsAsync(
            tenantA,
            ("support_phone", JsonString("+989120000011")),
            ("support_phones", JsonArray("+989120000011", "+989120000012")),
            ("websites", JsonArray("https://a.noor.example")));

        await PutSettingsAsync(
            tenantB,
            ("support_phone", JsonString("+989120000021")),
            ("support_phones", JsonArray("+989120000021")),
            ("websites", JsonArray("https://b.noor.example")));

        var shopA = await GetShopAsync(tenantA.Slug);
        var shopB = await GetShopAsync(tenantB.Slug);

        Assert.Equal(["+989120000011", "+989120000012"], shopA.SupportPhones.ToArray());
        Assert.Equal(["https://a.noor.example"], shopA.Websites.ToArray());
        Assert.Equal(["+989120000021"], shopB.SupportPhones.ToArray());
        Assert.Equal(["https://b.noor.example"], shopB.Websites.ToArray());

        Assert.DoesNotContain("+989120000021", string.Join('|', shopA.SupportPhones), StringComparison.Ordinal);
        Assert.DoesNotContain("+989120000011", string.Join('|', shopB.SupportPhones), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task About_MoreThanFiveContactValues_IsRejectedWith400_AndNothingIsWritten()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93015);
        var sixPhones = JsonSerializer.Serialize(Enumerable.Range(1, 6).Select(index => $"+98912000000{index}"));

        await PutSettingsAsync(merchant, ("store_bio", JsonString("bio")));

        var response = await merchant.Client.PutAsJsonAsync(
            new Uri("/api/v1/merchant/settings", UriKind.Relative),
            new
            {
                settings = new[]
                {
                    new { key = "store_bio", value = JsonString("bio") },
                    new { key = "support_phones", value = sixPhones },
                },
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

        var shop = await GetShopAsync(merchant.Slug);
        Assert.Empty(shop.SupportPhones);
        Assert.Equal("bio", shop.StoreBio);
    }

    [PostgresFact]
    public async Task About_AContactChannelValueThatIsNotAnArrayOfStrings_IsRejectedWith400()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 93016);

        string[] unusableValues =
        [
            JsonString("+989120000001"),
            JsonString("{\"phones\":[\"+989120000001\"]}"),
            "[\"+989120000001\",42]",
        ];

        foreach (var unusable in unusableValues)
        {
            var response = await merchant.Client.PutAsJsonAsync(
                new Uri("/api/v1/merchant/settings", UriKind.Relative),
                new
                {
                    settings = new[]
                    {
                        new { key = "support_phones", value = unusable },
                    },
                });

            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

            var shop = await GetShopAsync(merchant.Slug);
            Assert.Empty(shop.SupportPhones);
            Assert.Null(shop.SupportPhone);
        }
    }

    private static string JsonString(string value) => JsonSerializer.Serialize(value);

    private static string JsonArray(params string[] values) => JsonSerializer.Serialize(values);

    private static async Task PutSettingsAsync(
        MerchantTestClient merchant,
        params (string Key, string Value)[] settings)
    {
        var response = await merchant.Client.PutAsJsonAsync(
            new Uri("/api/v1/merchant/settings", UriKind.Relative),
            new
            {
                settings = settings
                    .Select(setting => new { key = setting.Key, value = setting.Value })
                    .ToArray(),
            });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Settings PUT failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
    }

    private async Task<(HttpStatusCode Status, string Body)> GetShopRawAsync(string slug)
    {
        using var anonymous = _factory.CreateClient();
        var response = await anonymous.GetAsync(new Uri($"/api/v1/storefront/{slug}", UriKind.Relative));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    private async Task<ShopDto> GetShopAsync(string slug)
    {
        var (status, body) = await GetShopRawAsync(slug);
        Assert.Equal(HttpStatusCode.OK, status);

        return JsonSerializer.Deserialize<ShopDto>(body, _json)!;
    }

    /// <summary>
    /// Reads the raw settings rows for the tenant. <c>IgnoreQueryFilters</c> is deliberate: this scope has no
    /// resolved tenant, and the test needs the generated row ids to prove they never appear in the response.
    /// </summary>
    private async Task<IReadOnlyList<Guid>> LoadSettingRowIdsAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.ShopSettings
            .IgnoreQueryFilters()
            .Where(setting => setting.TenantId == tenantId)
            .Select(setting => setting.Id)
            .ToListAsync();
    }

    private sealed record ShopDto(
        string Slug,
        string? StoreBio,
        string? SupportTelegram,
        List<SupportAccountDto> SupportTelegramAccounts,
        string? SupportPhone,
        List<string> SupportPhones,
        string? SupportEmail,
        List<string> SupportEmails,
        string? TelegramChannel,
        List<string> TelegramChannels,
        string? Instagram,
        List<string> Instagrams,
        string? Website,
        List<string> Websites,
        string? WorkingHours,
        string? ShopAddress,
        string? ShippingNote,
        List<CustomFieldDto> CustomFields);

    private sealed record SupportAccountDto(string? Label, string Username);

    private sealed record CustomFieldDto(string Key, string Value);
}
