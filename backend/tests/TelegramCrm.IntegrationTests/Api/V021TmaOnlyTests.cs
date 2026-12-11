using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.IdentityModel.Tokens;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>Boots the API with <c>AppAccess:EnforceTelegramMiniAppOnly = true</c>.</summary>
public sealed class TmaEnforcedApiFactory : CrmApiFactory
{
    public TmaEnforcedApiFactory()
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["AppAccess:EnforceTelegramMiniAppOnly"] = "true",
        })
    {
    }
}

/// <summary>
/// ADR-0003 end-to-end: deny-by-default enforcement, the exact exemption list (including the
/// compose healthcheck path), the <c>amr</c> claim requirement, the public redirect, and the
/// short-id product read.
/// </summary>
public sealed class V021TmaOnlyTests : IClassFixture<TmaEnforcedApiFactory>
{
    private const string _testSigningKey = "test-signing-key-at-least-32-bytes-long-0123456789";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly TmaEnforcedApiFactory _factory;

    public V021TmaOnlyTests(TmaEnforcedApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task AnonymousStorefrontAndMerchantReads_AreRefused_WithTelegramAuthRequired()
    {
        using var client = _factory.CreateClient();

        var storefront = await client.GetAsync(new Uri("/api/v1/storefront/any-shop", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, storefront.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(storefront)).Code);

        var products = await client.GetAsync(new Uri("/api/v1/storefront/any-shop/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, products.StatusCode);

        var merchantShop = await client.GetAsync(new Uri("/api/v1/merchant/shop", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, merchantShop.StatusCode);
    }

    /// <summary>
    /// v0.3.5-a §B5: the storefront-GET branch is per-shop and per-verb. Flipping the flag opens the shop
    /// read; it must not open writes, the merchant surface, or any other shop.
    /// </summary>
    [PostgresFact]
    public async Task OptedInShop_OpensOnlyItsOwnStorefrontReads()
    {
        var optedIn = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_300_001);
        var optedOut = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_300_002);

        var enabled = await optedIn.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { allowPublicWebCatalog = true },
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Equal(HttpStatusCode.OK, enabled.StatusCode);

        using var anonymous = _factory.CreateClient();

        var read = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{optedIn.Slug}/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);

        var stillClosed = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{optedOut.Slug}/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, stillClosed.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(stillClosed)).Code);

        var write = await anonymous.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{optedIn.Slug}/orders", UriKind.Relative),
            new { });
        Assert.Equal(HttpStatusCode.Unauthorized, write.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(write)).Code);

        var merchantRead = await anonymous.GetAsync(new Uri("/api/v1/merchant/orders", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, merchantRead.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(merchantRead)).Code);
    }

    [PostgresFact]
    public async Task TelegramIssuedToken_IsAccepted()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98201);

        var shop = await merchant.Client.GetFromJsonAsync<StorefrontShopDto>(
            new Uri($"/api/v1/storefront/{merchant.Slug}", UriKind.Relative), _json);

        Assert.Equal(merchant.Slug, shop!.Slug);
        Assert.NotNull(shop.MiniAppUrl);
        Assert.Equal($"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}", shop.MiniAppUrl);
    }

    [PostgresFact]
    public async Task AuthenticatedButNonTelegramToken_IsRefused()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98202);

        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", CreateTokenWithoutTelegramAuthMethod(merchant.TenantId));

        var response = await client.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task ExemptPaths_RemainReachable()
    {
        using var client = _factory.CreateClient();

        // The compose healthcheck calls exactly this path without a token (ADR-0003 B-1).
        var health = await client.GetAsync(new Uri("/api/v1/health", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);

        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: 98203) });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        // /files is exempt: a missing file is a 404, never the gate's 401.
        var file = await client.GetAsync(new Uri("/files/does-not-exist.png", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, file.StatusCode);
    }

    [PostgresFact]
    public async Task TmaRedirect_KnownShop_ReturnsOnlyTheLink()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98204);
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(
            new Uri($"/api/v1/public/tma-redirect?shopSlug={merchant.Slug}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());

        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = document.RootElement;

        var keys = root.EnumerateObject().Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).ToList();
        Assert.Equal(["found", "miniAppUrl", "shopName", "shopSlug"], keys);

        Assert.True(root.GetProperty("found").GetBoolean());
        Assert.Equal(merchant.Slug, root.GetProperty("shopSlug").GetString());
        Assert.Equal(
            $"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}",
            root.GetProperty("miniAppUrl").GetString());
    }

    [Fact]
    public async Task TmaRedirect_UnknownSlug_IsIndistinguishableFromMissing()
    {
        using var client = _factory.CreateClient();

        foreach (var slug in new[] { "never-existed-shop", "ab", new string('x', 41) })
        {
            var response = await client.GetAsync(
                new Uri($"/api/v1/public/tma-redirect?shopSlug={slug}", UriKind.Relative));

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var dto = await response.Content.ReadFromJsonAsync<TmaRedirectDto>(_json);
            Assert.False(dto!.Found);
            Assert.Null(dto.ShopName);
            Assert.Null(dto.MiniAppUrl);
            Assert.Equal(slug, dto.ShopSlug);
        }
    }

    [Fact]
    public async Task TmaRedirect_MissingSlug_Is400()
    {
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(new Uri("/api/v1/public/tma-redirect", UriKind.Relative));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("invalid_shop_slug", (await ReadProblemAsync(response)).Code);
    }

    [PostgresFact]
    public async Task ProductRead_AcceptsGuidAndShortId_AndRejectsOtherTokens()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98205);
        var productId = await CreateProductAsync(merchant, "Deep link product");

        var byGuid = await merchant.Client.GetFromJsonAsync<ProductDetailDto>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative), _json);

        Assert.Equal(22, byGuid!.ShortId.Length);
        Assert.NotNull(byGuid.MiniAppProductUrl);

        var byShortId = await merchant.Client.GetFromJsonAsync<ProductDetailDto>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{byGuid.ShortId}", UriKind.Relative), _json);

        Assert.Equal(byGuid.Id, byShortId!.Id);
        Assert.Equal(byGuid.Price, byShortId.Price);

        var shortToken = byGuid.ShortId[..21];
        var malformed = await merchant.Client.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{shortToken}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, malformed.StatusCode);
        Assert.Equal("product_not_found", (await ReadProblemAsync(malformed)).Code);
    }

    private static async Task<ProblemDto> ReadProblemAsync(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<ProblemDto>(_json)
        ?? throw new InvalidOperationException("Expected a ProblemDetails body.");

    /// <summary>
    /// A structurally valid, correctly signed token that carries <c>amr=dev</c> instead of
    /// <c>amr=tma</c> — i.e. authenticated, but not Telegram-issued.
    /// </summary>
    private static string CreateTokenWithoutTelegramAuthMethod(Guid tenantId)
    {
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(_testSigningKey));
        var credentials = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);

        var claims = new[]
        {
            new Claim("sub", Guid.NewGuid().ToString()),
            new Claim("telegram_user_id", "98299"),
            new Claim("tenant_id", tenantId.ToString()),
            new Claim("role", "MerchantOwner"),
            new Claim("amr", "dev"),
        };

        var token = new JwtSecurityToken(
            issuer: "telegram-crm-tests",
            audience: "telegram-crm-tests-web",
            claims: claims,
            notBefore: DateTime.UtcNow,
            expires: DateTime.UtcNow.AddMinutes(30),
            signingCredentials: credentials);

        return new JwtSecurityTokenHandler().WriteToken(token);
    }

    private static async Task<Guid> CreateProductAsync(MerchantTestClient merchant, string name)
    {
        var slug = $"cat-{Guid.NewGuid():N}"[..16];
        var categoryResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, isActive = true });
        categoryResponse.EnsureSuccessStatusCode();
        var category = await categoryResponse.Content.ReadFromJsonAsync<IdDto>(_json);

        var productResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = category!.Id, name, price = 1000m, stock = 3, isActive = true });
        productResponse.EnsureSuccessStatusCode();

        var product = await productResponse.Content.ReadFromJsonAsync<IdDto>(_json);
        return product!.Id;
    }

    private sealed record IdDto(Guid Id);

    private sealed record ProblemDto(string Code);

    private sealed record TmaRedirectDto(string ShopSlug, string? ShopName, string? MiniAppUrl, bool Found);

    private sealed record StorefrontShopDto(Guid Id, string Slug, string? MiniAppUrl);

    private sealed record ProductDetailDto(Guid Id, decimal Price, string ShortId, string? MiniAppProductUrl);
}
