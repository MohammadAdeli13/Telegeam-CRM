using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// ADR-0020 decision 1 / triage 1.3.a, 1.3.c — the worker's two write paths: a publish inserts the audit stamps,
/// an edit advances <c>PublishedRevision</c> and rewrites <c>UpdatedAt</c>, and neither ever regresses the channel.
/// </summary>
public sealed class ChannelPostWorkerTests
{
    private static readonly DateTimeOffset _now = new(2026, 12, 14, 9, 30, 0, TimeSpan.Zero);

    [Fact]
    public async Task Publish_StampsCreatedAtAndUpdatedAt_WithTheClock()
    {
        await using var bed = await TestBed.CreateAsync();
        var worker = bed.CreateWorker();

        var result = await worker.PublishAsync(bed.ProductId, revision: 1, attempt: 0, lastError: null);

        Assert.False(result.Terminal);
        var post = await bed.Db.ChannelPosts.IgnoreQueryFilters().SingleAsync();

        // Entity carries no default and the context installs no stamping interceptor: a missed assignment stores
        // 0001-01-01 and the merchant card renders «۱۱ دی -۶۲۱».
        Assert.Equal(_now, post.CreatedAt);
        Assert.Equal(_now, post.UpdatedAt);
        Assert.Equal(ChannelPost.StatusPublished, post.Status);
        Assert.Equal(1, post.PublishedRevision);
        Assert.Equal([11], post.MessageIds);
    }

    [Fact]
    public async Task Publish_SendsTheCompleteBodyOnce_AndAFollowUpOnlyWhenItDoesNotFit()
    {
        // Long enough to break even the 4096 text budget, so this also covers the media-less publish path — the
        // only one that can be exercised on the in-memory provider.
        await using var bed = await TestBed.CreateAsync(description: new string('ت', 4500));
        var worker = bed.CreateWorker();

        await worker.PublishAsync(bed.ProductId, revision: 1, attempt: 0, lastError: null);

        var caption = Assert.Single(bed.Sender.ChannelPosts);
        Assert.True(
            ChannelPostCaption.VisibleLength(caption.CaptionHtml) <= ChannelPublishCaptionBuilder.MaxTextCaptionLength,
            $"caption has {ChannelPostCaption.VisibleLength(caption.CaptionHtml)} visible characters");

        // The overflow becomes exactly one plain-text message carrying what the caption had to drop.
        var followUp = Assert.Single(bed.Sender.FollowUps);
        Assert.Contains(new string('ت', 100), followUp, StringComparison.Ordinal);
        Assert.DoesNotContain("…", followUp, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Publish_WithoutOverflow_SendsNoFollowUpMessage()
    {
        await using var bed = await TestBed.CreateAsync(description: "دوخت دستی");
        var worker = bed.CreateWorker();

        await worker.PublishAsync(bed.ProductId, revision: 1, attempt: 0, lastError: null);

        Assert.Single(bed.Sender.ChannelPosts);
        Assert.Empty(bed.Sender.FollowUps);
    }

    // The failure path and both edit paths go through ExecuteUpdateAsync, which the in-memory provider refuses to
    // translate; they are covered against real PostgreSQL in
    // backend/tests/TelegramCrm.IntegrationTests/Merchant/ChannelPublishFlowTests.cs.

    private sealed class TestBed : IAsyncDisposable
    {
        private TestBed(CrmDbContext db, TenantContext tenantContext, FakeSender sender, FakeChatLookup chatLookup)
        {
            Db = db;
            TenantContext = tenantContext;
            Sender = sender;
            ChatLookup = chatLookup;
        }

        public CrmDbContext Db { get; }

        public TenantContext TenantContext { get; }

        public FakeSender Sender { get; }

        public FakeChatLookup ChatLookup { get; }

        public Guid ProductId { get; private init; }

        public static async Task<TestBed> CreateAsync(
            string? description = null,
            bool hasChannelRights = true,
            bool existingPost = false)
        {
            var tenantContext = new TenantContext();
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseInMemoryDatabase($"channel-post-worker-{Guid.NewGuid():N}")
                .AddInterceptors(new TenantGuardInterceptor(tenantContext))
                .Options;

            var db = new CrmDbContext(options, tenantContext);
            var tenant = new Tenant
            {
                Id = Guid.NewGuid(),
                Slug = "demo-shop",
                Name = "فروشگاه آزمایشی",
                DefaultLanguage = "fa",
                Currency = "IRT",
                IsActive = true,
                FeatureFlags = TenantFeatureFlags.DefaultJson,
                CreatedAt = _now,
                UpdatedAt = _now,
            };
            db.Tenants.Add(tenant);

            var product = new Product
            {
                Id = Guid.NewGuid(),
                TenantId = tenant.Id,
                GlobalCategoryId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8"),
                Name = "کتان سفید",
                Description = description,
                Price = 500_000m,
                Stock = 5,
                ChannelRevision = 1,
                CreatedAt = _now,
                UpdatedAt = _now,
            };
            db.Products.Add(product);
            db.ProductCustomSpecifications.Add(new ProductCustomSpecification
            {
                TenantId = tenant.Id,
                ProductId = product.Id,
                Title = "جنس",
                Value = "کتان",
                Position = 0,
            });

            db.ChannelLinks.Add(new ChannelLink
            {
                Id = Guid.NewGuid(),
                TenantId = tenant.Id,
                ChatId = -1001234567890,
                Title = "کانال فروشگاه",
                IsActive = true,
                CreatedAt = _now,
                UpdatedAt = _now,
            });

            if (existingPost)
            {
                db.ChannelPosts.Add(new ChannelPost
                {
                    Id = Guid.NewGuid(),
                    TenantId = tenant.Id,
                    ProductId = product.Id,
                    ChatId = -1001234567890,
                    MessageIds = [11],
                    MediaGroupId = null,
                    PublishedRevision = 1,
                    CaptionHash = "stale-hash",
                    Status = ChannelPost.StatusPublished,
                    CreatedAt = _now.AddHours(-2),
                    UpdatedAt = _now.AddHours(-2),
                });
            }

            await db.SaveChangesAsync();
            tenantContext.SetTenant(tenant.Id);

            return new TestBed(db, tenantContext, new FakeSender(), new FakeChatLookup(hasChannelRights))
            {
                ProductId = product.Id,
            };
        }

        public ChannelPostWorker CreateWorker() => new(
            Db,
            Sender,
            ChatLookup,
            new FakeStorage(),
            new MiniAppLinkBuilder("jarasapp_bot", "shop", NullLogger<MiniAppLinkBuilder>.Instance),
            new FeaturesOptions { Enabled = true },
            new FixedClock(_now),
            TenantContext,
            NullLogger<ChannelPostWorker>.Instance);

        public ValueTask DisposeAsync() => Db.DisposeAsync();
    }

    private sealed class FixedClock(DateTimeOffset utcNow) : IClock
    {
        public DateTimeOffset UtcNow { get; } = utcNow;
    }

    private sealed class FakeChatLookup(bool hasRights) : ITelegramChatLookup
    {
        public Task<string?> GetChatUsernameAsync(long telegramUserId, CancellationToken cancellationToken = default) =>
            Task.FromResult<string?>(null);

        public Task<TelegramChannelLookupResult> GetChannelInfoAsync(
            string chatReference,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The channel post worker re-checks rights with GetChatMemberAsync.");

        public Task<bool> GetChatMemberAsync(long chatId, CancellationToken cancellationToken = default) =>
            Task.FromResult(hasRights);
    }

    private sealed class FakeStorage : IFileStorageService
    {
        public Task<string> SaveAsync(
            Guid tenantId,
            string entity,
            Guid entityId,
            string fileName,
            Stream content,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker only reads product images.");

        public Task DeleteAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker only reads product images.");

        public Task<Stream?> OpenReadAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            Task.FromResult<Stream?>(null);

        public string GetPublicUrl(string storagePath) => storagePath;
    }

    private sealed class FakeSender : ITelegramBotSender
    {
        public List<string> Messages { get; } = [];

        /// <summary>Every overflow follow-up the worker sent, in the order it sent them.</summary>
        public List<string> FollowUps { get; } = [];

        private long _followUpId;

        public List<(string CaptionHtml, int MediaCount)> ChannelPosts { get; } = [];

        public List<(long ChatId, int MessageId, string CaptionHtml)> Edits { get; } = [];

        public Task SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
        {
            Messages.Add(text);
            return Task.CompletedTask;
        }

        public Task<long> SendChannelFollowUpAsync(
            long chatId,
            string text,
            TelegramParseMode parseMode = TelegramParseMode.Html,
            CancellationToken cancellationToken = default)
        {
            FollowUps.Add(text);
            return Task.FromResult(++_followUpId);
        }

        public Task EditChannelFollowUpAsync(
            long chatId,
            long messageId,
            string text,
            TelegramParseMode parseMode = TelegramParseMode.Html,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The in-memory provider cannot reach the edit path; see ChannelPublishFlowTests.");

        public Task DeleteChannelMessageAsync(long chatId, long messageId, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The in-memory provider cannot reach the edit path; see ChannelPublishFlowTests.");

        public Task<ChannelPostSendResult> SendChannelPostMediaAsync(
            long chatId,
            string captionHtml,
            IReadOnlyList<ChannelPhoto> photos,
            CancellationToken cancellationToken = default)
        {
            ChannelPosts.Add((captionHtml, photos.Count));
            return Task.FromResult(new ChannelPostSendResult([11], MediaGroupId: null));
        }

        public Task EditChannelPostAsync(
            long chatId,
            int messageId,
            string captionHtml,
            CancellationToken cancellationToken = default)
        {
            Edits.Add((chatId, messageId, captionHtml));
            return Task.CompletedTask;
        }

        public Task<ChannelSendResult> SendChannelPostAsync(
            string chat,
            string captionHtml,
            string? followUpHtml,
            IReadOnlyList<ChannelPhoto> photos,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker sends media posts through SendChannelPostMediaAsync.");

        public Task SendUrlButtonAsync(
            long chatId,
            string text,
            string buttonText,
            string url,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker never sends buttons to a buyer.");

        public Task SendMessageWithMarkupAsync(
            long chatId,
            string text,
            string replyMarkupJson,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker never sends keyboards.");

        public Task SendDocumentAsync(
            long chatId,
            string fileName,
            string contentType,
            Stream content,
            string? captionHtml,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker never sends documents.");

        public Task AnswerCallbackQueryAsync(
            string callbackQueryId,
            string? text,
            bool showAlert = false,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker never answers callbacks.");

        public Task EditMessageReplyMarkupAsync(
            long chatId,
            long messageId,
            string? replyMarkupJson,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The worker never edits keyboards.");
    }
}
