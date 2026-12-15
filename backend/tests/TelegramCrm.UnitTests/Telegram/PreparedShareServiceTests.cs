using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// ADR D-W2-3 / D-W2-4 — prepared-share composition: the title stays raw, the message text is escaped so a
/// hostile product name cannot close the anchor, the article id is deterministic per (kind, target, day),
/// the product lookup is pinned to the resolved shop, and every failure that is not a 404/422 collapses
/// into <c>share_unavailable</c>.
/// </summary>
public sealed class PreparedShareServiceTests
{
    private const string _botUsername = "jarasapp_bot";
    private const string _shortName = "shop";
    private const long _telegramUserId = 777001;
    private const string _hostileName = "<b>x</b> & \"y\" </a><a href=\"https://evil.example\">pwn";

    [Fact]
    public async Task ProductShare_EscapesTheName_SoTheAnchorCannotBeClosed()
    {
        var bed = await TestBed.CreateAsync(productName: _hostileName, price: 1250000m);

        var prepared = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));

        var command = Assert.Single(bed.Sender.Commands);
        Assert.Equal(bed.Sender.PreparedMessageId, prepared.PreparedMessageId);

        // The share sheet renders the title as plain text: it must be the raw name, never HTML entities.
        Assert.Equal(_hostileName, command.Title);

        // Exactly one anchor, and its text decodes back to the original name.
        Assert.Equal(1, CountOccurrences(command.MessageTextHtml, "<a "));
        Assert.Equal(1, CountOccurrences(command.MessageTextHtml, "</a>"));

        var open = command.MessageTextHtml.IndexOf('>', StringComparison.Ordinal);
        var close = command.MessageTextHtml.LastIndexOf("</a>", StringComparison.Ordinal);
        var innerText = command.MessageTextHtml[(open + 1)..close];

        Assert.Equal(_hostileName, WebUtility.HtmlDecode(innerText));
        Assert.DoesNotContain("<b>", command.MessageTextHtml, StringComparison.Ordinal);

        // The exact serialized message_text: the builder's link, the escaped name, then «price currency».
        var expected = $"<a href=\"{bed.ExpectedProductUrl}\">{WebUtility.HtmlEncode(_hostileName)}</a>\n" +
            $"{WebUtility.HtmlEncode("۱,۲۵۰,۰۰۰ ریال")}";
        Assert.Equal(expected, command.MessageTextHtml);
    }

    [Fact]
    public async Task ProductShare_SendsTheRawTitle_AndTheBuilderLinkVerbatim()
    {
        var bed = await TestBed.CreateAsync(
            language: "en",
            productName: "O'Neill 5 > 3",
            price: 99.5m,
            currency: "USD");

        await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));

        var command = Assert.Single(bed.Sender.Commands);

        // Title: plain text, untouched (no &#39;, no &gt;).
        Assert.Equal("O'Neill 5 > 3", command.Title);

        // href: exactly what MiniAppLinkBuilder returned — never re-composed here.
        Assert.StartsWith($"<a href=\"{bed.ExpectedProductUrl}\">", command.MessageTextHtml, StringComparison.Ordinal);
        Assert.EndsWith("\n99.50 Dollar", command.MessageTextHtml, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ShopShare_IsASingleAnchor_AndTargetsTheCallersTelegramIdFromTheClaim()
    {
        var bed = await TestBed.CreateAsync(shopName: "گالری نور — کیف چرمی");

        var prepared = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ShopKind, bed.Slug.ToUpperInvariant()));

        var command = Assert.Single(bed.Sender.Commands);

        Assert.Equal(_telegramUserId, command.TargetUserId);
        Assert.Equal("گالری نور — کیف چرمی", command.Title);
        Assert.Equal($"<a href=\"{bed.ExpectedShopUrl}\">گالری نور — کیف چرمی</a>", command.MessageTextHtml);
        Assert.Equal(bed.Sender.ExpiresAt, prepared.ExpiresAt);
    }

    [Fact]
    public async Task ArticleId_IsDeterministicPerKindTargetAndDay_AndFitsTheBotLimit()
    {
        var bed = await TestBed.CreateAsync();

        var first = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));
        var second = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));

        Assert.Equal(bed.Sender.PreparedMessageId, first.PreparedMessageId);
        Assert.Equal(first.PreparedMessageId, second.PreparedMessageId);

        var commands = bed.Sender.Commands;
        Assert.Equal(2, commands.Count);
        Assert.Equal(commands[0].ArticleId, commands[1].ArticleId);
        Assert.StartsWith($"ps_{PreparedShareService.ProductKind}_", commands[0].ArticleId, StringComparison.Ordinal);
        Assert.True(commands[0].ArticleId.Length <= PreparedShareService.MaxArticleIdLength);

        // A product and a shop never collide, and a new UTC day yields a new id.
        await bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, bed.Slug));
        var shopArticleId = bed.Sender.Commands[^1].ArticleId;
        Assert.NotEqual(commands[0].ArticleId, shopArticleId);
        Assert.StartsWith($"ps_{PreparedShareService.ShopKind}_", shopArticleId, StringComparison.Ordinal);

        bed.Clock.Advance(TimeSpan.FromDays(1));
        await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));
        Assert.NotEqual(commands[0].ArticleId, bed.Sender.Commands[^1].ArticleId);
        Assert.True(bed.Sender.Commands[^1].ArticleId.Length <= PreparedShareService.MaxArticleIdLength);
    }

    [Fact]
    public async Task UnknownKind_Is422_InvalidShareKind()
    {
        var bed = await TestBed.CreateAsync();

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest("banner", bed.Slug)));

        Assert.Equal("invalid_share_kind", error.Code);
        Assert.Empty(bed.Sender.Commands);
    }

    [Fact]
    public async Task ProductKindWithoutId_Is422_ProductIdRequired()
    {
        var bed = await TestBed.CreateAsync();

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                bed.Slug,
                ProductId: null)));

        Assert.Equal("product_id_required", error.Code);
        Assert.Empty(bed.Sender.Commands);
    }

    [Fact]
    public async Task ProductKindWithEmptyGuid_Is422_ProductIdRequired()
    {
        var bed = await TestBed.CreateAsync();

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                bed.Slug,
                Guid.Empty)));

        Assert.Equal("product_id_required", error.Code);
    }

    [Theory]
    [InlineData("never-existed-shop")]
    [InlineData("")]
    [InlineData("   ")]
    public async Task UnknownOrBlankShop_Is404_ShopNotFound(string slug)
    {
        var bed = await TestBed.CreateAsync();

        var error = await Assert.ThrowsAsync<NotFoundException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, slug)));

        Assert.Equal("shop_not_found", error.Code);
        Assert.Empty(bed.Sender.Commands);
    }

    [Fact]
    public async Task InactiveShop_IsMaskedAs_ShopNotFound_IdenticallyToUnknown()
    {
        var bed = await TestBed.CreateAsync(shopActive: false);

        var inactive = await Assert.ThrowsAsync<NotFoundException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, bed.Slug)));

        var unknown = await Assert.ThrowsAsync<NotFoundException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, "never-existed-shop")));

        Assert.Equal("shop_not_found", inactive.Code);
        Assert.Equal("shop_not_found", unknown.Code);
        // Masked identically: same code, same message — the caller cannot tell the two apart.
        Assert.Equal(unknown.Message, inactive.Message);
    }

    [Fact]
    public async Task AbsentOrInactiveProduct_Is404_ProductNotFound()
    {
        var absent = await TestBed.CreateAsync();
        var absentError = await Assert.ThrowsAsync<NotFoundException>(() =>
            absent.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                absent.Slug,
                Guid.NewGuid())));

        Assert.Equal("product_not_found", absentError.Code);

        var inactive = await TestBed.CreateAsync(productActive: false);
        var inactiveError = await Assert.ThrowsAsync<NotFoundException>(() =>
            inactive.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                inactive.Slug,
                inactive.ProductId)));

        Assert.Equal("product_not_found", inactiveError.Code);
        Assert.Empty(absent.Sender.Commands);
        Assert.Empty(inactive.Sender.Commands);
    }

    [Fact]
    public async Task ProductOfAnotherShop_Is404_ProductNotFound_EvenForAnExistingId()
    {
        var bed = await TestBed.CreateAsync();

        // A second, active shop the caller could legitimately share from.
        var otherShopId = Guid.NewGuid();
        bed.Db.Tenants.Add(new Tenant
        {
            Id = otherShopId,
            Slug = "other-gallery",
            Name = "Other gallery",
            CreatedAt = bed.Clock.UtcNow,
            UpdatedAt = bed.Clock.UtcNow,
        });
        await bed.Db.SaveChangesAsync();

        var error = await Assert.ThrowsAsync<NotFoundException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                "other-gallery",
                bed.ProductId)));

        Assert.Equal("product_not_found", error.Code);
        Assert.Empty(bed.Sender.Commands);
    }

    [Fact]
    public async Task NullMiniAppLink_Is_ShareUnavailable()
    {
        // Unusable bot configuration: BaseLink is null, so no URL can exist for either kind.
        var bed = await TestBed.CreateAsync(botUsername: null);

        var productError = await Assert.ThrowsAsync<DomainException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(
                PreparedShareService.ProductKind,
                bed.Slug,
                bed.ProductId)));

        var shopError = await Assert.ThrowsAsync<DomainException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, bed.Slug)));

        Assert.Equal(PreparedShareService.ShareUnavailableCode, productError.Code);
        Assert.Equal(PreparedShareService.ShareUnavailableCode, shopError.Code);
        Assert.Empty(bed.Sender.Commands);
    }

    [Fact]
    public async Task ProductShare_WithA33CharacterShopSlug_NowProducesAPreparedMessage()
    {
        // Regression pin for the hotfix: 33 characters is legal (slugs are 3..40) and, under the real
        // 512-character startapp budget, the product payload (31 + 33 = 64 characters) fits. It used to
        // be rejected as "unusable" and turned into 503; it must now reach Telegram.
        var bed = await TestBed.CreateAsync(slug: new string('s', 33));

        var prepared = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));

        Assert.NotNull(bed.ExpectedProductUrl);
        var command = Assert.Single(bed.Sender.Commands);
        Assert.Equal(bed.Sender.PreparedMessageId, prepared.PreparedMessageId);
        Assert.StartsWith($"<a href=\"{bed.ExpectedProductUrl}\">", command.MessageTextHtml, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ProductShare_WithA41CharacterStartAppPayload_ProducesTheCleanAnchorMessage()
    {
        // The payload from the incident: shop_dsadasadca__p_{token} — 41 characters.
        var bed = await TestBed.CreateAsync(slug: "dsadasadca", productName: "کیف چرمی", price: 1250000m);

        var prepared = await bed.Service.PrepareAsync(
            new PrepareShareRequest(PreparedShareService.ProductKind, bed.Slug, bed.ProductId));

        var expectedUrl =
            $"https://t.me/jarasapp_bot/shop?startapp=shop_dsadasadca__p_{ProductShortId.Encode(bed.ProductId)}";
        Assert.Equal(expectedUrl, bed.ExpectedProductUrl);

        var payload = expectedUrl[(expectedUrl.IndexOf('=') + 1)..];
        Assert.Equal($"shop_dsadasadca__p_{ProductShortId.Encode(bed.ProductId)}", payload);
        Assert.Equal(41, payload.Length);

        var command = Assert.Single(bed.Sender.Commands);
        Assert.Equal(bed.Sender.PreparedMessageId, prepared.PreparedMessageId);

        var expected = $"<a href=\"{expectedUrl}\">{WebUtility.HtmlEncode("کیف چرمی")}</a>\n" +
            $"{WebUtility.HtmlEncode("۱,۲۵۰,۰۰۰ ریال")}";
        Assert.Equal(expected, command.MessageTextHtml);

        // One anchor, and the second line is the price only — never a raw URL.
        Assert.Equal(1, CountOccurrences(command.MessageTextHtml, "<a "));
        Assert.Equal(1, CountOccurrences(command.MessageTextHtml, "</a>"));
        Assert.DoesNotContain("https://", command.MessageTextHtml.Split('\n')[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task NullTelegramIdentity_IsAnAuthenticationFailure_NotAShareFailure()
    {
        var bed = await TestBed.CreateAsync(telegramUserId: null);

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            bed.Service.PrepareAsync(new PrepareShareRequest(PreparedShareService.ShopKind, bed.Slug)));

        Assert.Empty(bed.Sender.Commands);
    }

    // The `fa` rows carry Persian digits with the ASCII separators the Mini App uses (backend matches
    // frontend/src/shared/lib/format.ts); the `en` rows stay ASCII.
    [Theory]
    [InlineData("IRT", "fa", "۱,۲۳۵ تومان")]
    [InlineData("IRR", "fa", "۱,۲۳۵ ریال")]
    [InlineData("USD", "fa", "۱,۲۳۴.۵۶ دلار")]
    [InlineData("EUR", "fa", "۱,۲۳۴.۵۶ یورو")]
    [InlineData("IRT", "en", "1,235 Toman")]
    [InlineData("IRR", "en", "1,235 Rial")]
    [InlineData("USD", "en", "1,234.56 Dollar")]
    [InlineData("EUR", "en", "1,234.56 Euro")]
    public async Task ProductShare_AllCurrencyLabels_KeepTheExistingFractionRules(string currency, string language, string expected)
    {
        var bed = await TestBed.CreateAsync(currency: currency, language: language, price: 1234.56m);
        await bed.Service.PrepareAsync(new PrepareShareRequest("product", bed.Slug, bed.ProductId));
        Assert.EndsWith("\n" + WebUtility.HtmlEncode(expected), Assert.Single(bed.Sender.Commands).MessageTextHtml, StringComparison.Ordinal);
    }

    private static int CountOccurrences(string text, string value)
    {
        var count = 0;
        var index = 0;
        while ((index = text.IndexOf(value, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += value.Length;
        }

        return count;
    }

    /// <summary>In-memory storefront with one active shop and (optionally) one product.</summary>
    private sealed class TestBed
    {
        private TestBed(
            CrmDbContext db,
            PreparedShareService service,
            RecordingPreparedMessageSender sender,
            FakeClock clock,
            string slug,
            Guid productId,
            string expectedShopUrl,
            string? expectedProductUrl)
        {
            Db = db;
            Service = service;
            Sender = sender;
            Clock = clock;
            Slug = slug;
            ProductId = productId;
            ExpectedShopUrl = expectedShopUrl;
            ExpectedProductUrl = expectedProductUrl;
        }

        public CrmDbContext Db { get; }

        public PreparedShareService Service { get; }

        public RecordingPreparedMessageSender Sender { get; }

        public FakeClock Clock { get; }

        public string Slug { get; }

        public Guid ProductId { get; }

        public string ExpectedShopUrl { get; }

        /// <summary>
        /// <c>null</c> when the builder cannot produce a product link (unusable configuration or an over-long
        /// slug) — the service turns that into <c>share_unavailable</c>, it never substitutes a shop link.
        /// </summary>
        public string? ExpectedProductUrl { get; }

        public static async Task<TestBed> CreateAsync(
            string shopName = "گالری نور",
            string language = "fa",
            bool shopActive = true,
            string productName = "کیف چرمی",
            decimal price = 1250000m,
            string currency = "IRR",
            bool productActive = true,
            string? botUsername = _botUsername,
            long? telegramUserId = _telegramUserId,
            string? slug = null)
        {
            var clock = new FakeClock(new DateTimeOffset(2026, 12, 3, 9, 30, 0, TimeSpan.Zero));
            var context = new TenantContext();
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .AddInterceptors(new TenantGuardInterceptor(context))
                .Options;

            var db = new CrmDbContext(options, context);
            var resolvedSlug = slug ?? $"noor-{Guid.NewGuid():N}"[..20];
            var tenant = new Tenant
            {
                Id = Guid.NewGuid(),
                Slug = resolvedSlug,
                Name = shopName,
                DefaultLanguage = language,
                Currency = currency,
                IsActive = shopActive,
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow,
            };

            db.Tenants.Add(tenant);
            await db.SaveChangesAsync();

            context.SetTenant(tenant.Id);

            var categoryId = Guid.NewGuid();
            db.Categories.Add(new Category
            {
                Id = categoryId,
                TenantId = tenant.Id,
                Name = "Category",
                Slug = "category",
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow,
            });
            var productId = Guid.NewGuid();
            db.Products.Add(new Product
            {
                Id = productId,
                TenantId = tenant.Id,
                CategoryId = categoryId,
                Name = productName,
                Price = price,
                Stock = 3,
                IsActive = productActive,
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow,
            });

            await db.SaveChangesAsync();

            // The request carries no resolved tenant: the service itself must pin the shop it resolved.
            context.SetTenant(null);

            var links = new MiniAppLinkBuilder(botUsername, _shortName, NullLogger<MiniAppLinkBuilder>.Instance);
            var sender = new RecordingPreparedMessageSender();

            var service = new PreparedShareService(
                db,
                new FakeCurrentUser(telegramUserId),
                context,
                clock,
                links,
                sender);

            return new TestBed(
                db,
                service,
                sender,
                clock,
                resolvedSlug,
                productId,
                links.BuildShopLink(resolvedSlug)!,
                links.BuildProductLink(resolvedSlug, productId));
        }
    }

    private sealed class RecordingPreparedMessageSender : ITelegramPreparedMessageSender
    {
        private readonly List<PreparedInlineMessageCommand> _commands = [];

        public IReadOnlyList<PreparedInlineMessageCommand> Commands => _commands;

        public string PreparedMessageId { get; } = "prepared-message-test-id";

        public DateTimeOffset? ExpiresAt { get; } = new(2026, 12, 3, 10, 0, 0, TimeSpan.Zero);

        public Task<PreparedInlineMessageResult> SaveAsync(
            PreparedInlineMessageCommand command,
            CancellationToken cancellationToken = default)
        {
            _commands.Add(command);
            return Task.FromResult(new PreparedInlineMessageResult(PreparedMessageId, ExpiresAt));
        }
    }

    private sealed class FakeCurrentUser(long? telegramUserId) : ICurrentUser
    {
        public Guid? UserId { get; } = Guid.NewGuid();

        public long? TelegramUserId { get; } = telegramUserId;

        public string? Role => null;

        public bool IsAuthenticated => TelegramUserId.HasValue;
    }

    private sealed class FakeClock(DateTimeOffset utcNow) : IClock
    {
        public DateTimeOffset UtcNow { get; private set; } = utcNow;

        public void Advance(TimeSpan delta) => UtcNow = UtcNow.Add(delta);
    }
}
