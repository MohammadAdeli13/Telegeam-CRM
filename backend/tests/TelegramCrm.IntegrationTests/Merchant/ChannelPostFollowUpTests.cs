using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Telegram.Bot.Exceptions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

/// <summary>
/// v0.4.0 QA sweep §B1 — the overflow follow-up message is part of the live post, not a one-off gift at publish time.
/// </summary>
/// <remarks>
/// The worker used to send the remainder once and never look at it again, so after the first caption edit the channel
/// showed a fresh card and a stale remainder, and an edit that made the body fit left the old remainder behind forever.
/// These tests drive the whole lifecycle against real PostgreSQL 16 — publish, edit, shrink, grow — and assert at the
/// message level (what the fake Bot API received), never at the log level: a test that only reads logs cannot tell a
/// rewritten message from a duplicate one.
/// </remarks>
public sealed class ChannelPostFollowUpTests
{
    private const long _chatId = -1009876543210L;

    private static readonly JsonSerializerOptions _payloadJson = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Long description plus a wide specification sheet, so the rendered body exceeds the 4096-rune text budget and the
    /// post is published as compact card + one follow-up. The description alone stays under the merchant's 4000-char
    /// cap so it can be edited through the real product service.
    /// </summary>
    private const int _oversizeDescriptionLength = 3790;

    private static string OversizeDescription(string marker) =>
        marker + " " + new string('ت', _oversizeDescriptionLength);

    /// <summary>
    /// Fifteen custom specification rows; together with the description they push the body over budget.
    /// v0.11.0 §4.6 captions read ProductCustomSpecifications (other-products leaf), never legacy SpecificationsJson.
    /// </summary>
    private const int _customSpecificationCount = 15;

    /// <summary>
    /// Description of the single-photo case from the QA sweep: 1 500 characters, so the rendered body (~1 654 visible
    /// characters) fits the 4096 text budget but not the 1024 media budget. That gap is the whole defect — it is the
    /// only band in which the publish and edit paths can disagree about which shape the post is.
    /// </summary>
    private const int _singlePhotoDescriptionLength = 1500;

    private static string SinglePhotoDescription(string marker) =>
        marker + " " + new string('ت', _singlePhotoDescriptionLength);

    [PostgresFact]
    public async Task OversizePost_KeepsExactlyOneFollowUp_InStepWithEveryCaptionEdit()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000201);
        var productId = await SeedProductAsync(factory, merchant.TenantId, OversizeDescription("اول"), oversizeSpecifications: true);

        // --- Publish: compact card + exactly one follow-up, and its id is stamped on the row ------------------
        await PublishAsync(factory, merchant.TenantId, productId);

        var original = Assert.Single(factory.TelegramSender.ChannelFollowUps);
        Assert.Equal(_chatId, original.ChatId);
        Assert.Contains("اول", original.Text, StringComparison.Ordinal);

        Assert.Equal(
            original.MessageId,
            await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));
        Assert.Equal(ChannelPost.StatusPublished, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.Status));

        // --- Edit the description, body still oversize: the same message is rewritten, never re-sent -----------
        await EditDescriptionAsync(factory, merchant.TenantId, productId, OversizeDescription("دوم"));

        // The compact card is byte-identical (it never contained the description), so the caption call is issued and
        // Telegram answers «not modified» in production; what must move is the follow-up.
        Assert.Single(factory.TelegramSender.ChannelFollowUpEdits);
        var rewritten = factory.TelegramSender.ChannelFollowUpEdits[0];
        Assert.Equal(original.MessageId, rewritten.MessageId);
        Assert.Contains("دوم", rewritten.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("اول", rewritten.Text, StringComparison.Ordinal);

        // Still exactly one live follow-up: an edited message, not a second one piled on top.
        var live = Assert.Single(factory.TelegramSender.LiveChannelFollowUps);
        Assert.Equal(original.MessageId, live.MessageId);
        Assert.Empty(factory.TelegramSender.ChannelDeletes);
        Assert.Equal(
            original.MessageId,
            await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

        // --- Edit down to a body that fits: the follow-up is deleted and the id cleared ------------------------
        var shortDescription = "دوخت دستی با نخ ابریشمی";
        await EditDescriptionAsync(factory, merchant.TenantId, productId, shortDescription);

        var deleted = Assert.Single(factory.TelegramSender.ChannelDeletes);
        Assert.Equal(original.MessageId, deleted.MessageId);
        Assert.Empty(factory.TelegramSender.LiveChannelFollowUps);

        // The caption now carries the whole card — this is the edit that visibly changes on the channel.
        var captioned = factory.TelegramSender.ChannelEdits[^1];
        Assert.Contains(shortDescription, captioned.CaptionHtml, StringComparison.Ordinal);

        Assert.Null(await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

        // --- Edit back to oversize: a new follow-up is sent and re-stamped -----------------------------------
        await EditDescriptionAsync(factory, merchant.TenantId, productId, OversizeDescription("سوم"));

        Assert.Equal(2, factory.TelegramSender.ChannelFollowUps.Count);
        var resent = factory.TelegramSender.LiveChannelFollowUps.Single();
        Assert.NotEqual(original.MessageId, resent.MessageId);
        Assert.Contains("سوم", resent.Text, StringComparison.Ordinal);
        Assert.Equal(
            resent.MessageId,
            await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));
        Assert.Equal(ChannelPost.StatusEdited, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.Status));
    }

    /// <summary>
    /// A post whose body fits must not acquire a follow-up on an edit: the id was never stamped, so there is nothing to
    /// edit and nothing to send.
    /// </summary>
    [PostgresFact]
    public async Task PostThatFits_StampsNoFollowUp_AndEditsNeverSendOne()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000202);
        var productId = await SeedProductAsync(factory, merchant.TenantId, "دوخت دستی");

        await PublishAsync(factory, merchant.TenantId, productId);

        Assert.Empty(factory.TelegramSender.ChannelFollowUps);
        Assert.Null(await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

        await EditDescriptionAsync(factory, merchant.TenantId, productId, "دوخت دستی با نخ ابریشمی");

        Assert.Empty(factory.TelegramSender.ChannelFollowUps);
        Assert.Empty(factory.TelegramSender.ChannelFollowUpEdits);
        Assert.Empty(factory.TelegramSender.ChannelDeletes);
    }

    /// <summary>
    /// QA sweep §7.4, CRITICAL: one photo is a <em>media</em> post even though it has no album id and one message id.
    /// The publish path used the 1024 media budget and the caption-sync path re-derived "has media" from the ids, saw
    /// a single id, and switched to the 4096 text budget — so the first description-only edit pushed the full body into
    /// a photo caption and deleted the follow-up. This is the single-photo twin of the album test above, and it asserts
    /// the budget on every message the fake Bot API was handed.
    /// </summary>
    [PostgresFact]
    public async Task SinglePhotoPost_UsesTheMediaBudgetOnPublishAndOnEveryEdit()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000203);
        var productId = await SeedProductAsync(
            factory,
            merchant.TenantId,
            SinglePhotoDescription("اول"),
            channelRevision: 0,
            withPhoto: true);

        try
        {
            // --- Publish (revision 0): one sendPhoto, a media-budget caption and exactly one follow-up -------------
            await PublishAsync(factory, merchant.TenantId, productId, revision: 0);

            var send = Assert.Single(factory.TelegramSender.ChannelPostSends);
            Assert.Single(send.FileNames);
            Assert.True(
                ChannelPostCaption.VisibleLength(send.CaptionHtml) <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
                $"the published photo caption has {ChannelPostCaption.VisibleLength(send.CaptionHtml)} visible characters");

            var followUp = Assert.Single(factory.TelegramSender.ChannelFollowUps);
            Assert.Contains("اول", followUp.Text, StringComparison.Ordinal);
            Assert.DoesNotContain("…", followUp.Text, StringComparison.Ordinal);

            // The media intent is stamped from the fact the publish path used, so the edit path cannot re-derive it wrong.
            Assert.True(await ReadPostAsync(factory, merchant.TenantId, productId, post => post.HasMedia));
            Assert.Equal(
                followUp.MessageId,
                await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

            // --- Edit the description only (revision 1): every caption stays inside 1024, the follow-up moves ------
            await EditDescriptionAsync(factory, merchant.TenantId, productId, SinglePhotoDescription("دوم"));

            Assert.NotEmpty(factory.TelegramSender.ChannelEdits);
            foreach (var captionEdit in factory.TelegramSender.ChannelEdits)
            {
                Assert.True(
                    ChannelPostCaption.VisibleLength(captionEdit.CaptionHtml) <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
                    $"caption edit to message {captionEdit.MessageId} carries " +
                    $"{ChannelPostCaption.VisibleLength(captionEdit.CaptionHtml)} visible characters (media budget " +
                    $"{ChannelPublishCaptionBuilder.MaxMediaCaptionLength})");
            }

            // Rewritten, not deleted: the remainder is the only place the edited description can live on a photo post.
            Assert.Empty(factory.TelegramSender.ChannelDeletes);
            Assert.Single(factory.TelegramSender.ChannelFollowUps);
            var rewritten = Assert.Single(factory.TelegramSender.ChannelFollowUpEdits);
            Assert.Equal(followUp.MessageId, rewritten.MessageId);
            Assert.Contains("دوم", rewritten.Text, StringComparison.Ordinal);
            Assert.DoesNotContain("اول", rewritten.Text, StringComparison.Ordinal);
            Assert.Equal(followUp.MessageId, Assert.Single(factory.TelegramSender.LiveChannelFollowUps).MessageId);

            Assert.Equal(ChannelPost.StatusEdited, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.Status));
            Assert.Equal(1, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.PublishedRevision));
            Assert.Equal(
                followUp.MessageId,
                await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));
        }
        finally
        {
            DeleteTenantStorage(merchant.TenantId);
        }
    }

    /// <summary>
    /// Defence in depth for a post whose stored media intent is <c>false</c> while the live message is a photograph —
    /// exactly the row shape the migration backfill produces for a pre-existing single-photo post. The Bot API then
    /// rejects the text-budget caption once; the worker must rebuild with the media budget, deliver the overflow as the
    /// follow-up, and never spend the six-attempt retry budget on a caption that will always be refused.
    /// </summary>
    [PostgresFact]
    public async Task CaptionTooLongFromTheBotApi_RebuildsWithTheMediaBudget_AndRetriesOnce()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000204);
        var productId = await SeedProductAsync(
            factory,
            merchant.TenantId,
            SinglePhotoDescription("اول"),
            channelRevision: 0,
            withPhoto: true);

        try
        {
            var logger = new RecordingLogger<ChannelPostWorker>();

            await PublishAsync(factory, merchant.TenantId, productId, revision: 0, logger: logger);
            var followUp = Assert.Single(factory.TelegramSender.ChannelFollowUps);

            // A row written before the migration: the backfill rule (media_group_id, or more than one message id)
            // cannot see a single photo, so such a post stays HasMedia = false and relies on this fallback.
            await FlipHasMediaOffAsync(factory, merchant.TenantId, productId);
            logger.Messages.Clear();

            factory.TelegramSender.NextCaptionEditFailure =
                new ApiRequestException("Bad Request: message caption is too long", 400);
            await EditDescriptionAsync(factory, merchant.TenantId, productId, SinglePhotoDescription("دوم"), logger);

            // One rejected attempt plus exactly one retry: the fallback must not burn the retry budget.
            Assert.Equal(2, factory.TelegramSender.CaptionEditAttempts);
            var retried = Assert.Single(factory.TelegramSender.ChannelEdits);
            Assert.True(
                ChannelPostCaption.VisibleLength(retried.CaptionHtml) <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
                $"the rebuilt caption has {ChannelPostCaption.VisibleLength(retried.CaptionHtml)} visible characters");

            // Compact card + follow-up, the publish shape — never the full body inside a photo caption.
            var rewritten = Assert.Single(factory.TelegramSender.ChannelFollowUpEdits);
            Assert.Equal(followUp.MessageId, rewritten.MessageId);
            Assert.Contains("دوم", rewritten.Text, StringComparison.Ordinal);
            Assert.Empty(factory.TelegramSender.ChannelDeletes);

            Assert.Equal(ChannelPost.StatusEdited, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.Status));
            Assert.Equal(1, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.PublishedRevision));
            Assert.Null(await ReadPostAsync(factory, merchant.TenantId, productId, post => post.LastError));

            var warning = Assert.Single(logger.Messages, entry => entry.Level == LogLevel.Warning);
            Assert.Contains("caption", warning.Message, StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            DeleteTenantStorage(merchant.TenantId);
        }
    }

    private static async Task PublishAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        var result = await RunWorkerAsync(
            factory,
            tenantId,
            (worker, _) => worker.PublishAsync(productId, revision: 1, attempt: 0, lastError: null));
        Assert.False(result.Terminal);
    }

    private static async Task PublishAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        long revision,
        ILogger<ChannelPostWorker>? logger = null)
    {
        var result = await RunWorkerAsync(
            factory,
            tenantId,
            (worker, _) => worker.PublishAsync(productId, revision: revision, attempt: 0, lastError: null),
            logger);
        Assert.False(result.Terminal);
    }

    /// <summary>
    /// Updates the description through the merchant service (the real producer), then dispatches the one queued
    /// caption update through the worker — the same two-step the outbox processor performs in production.
    /// </summary>
    private static async Task EditDescriptionAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        string description,
        ILogger<ChannelPostWorker>? logger = null)
    {
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
            var products = scope.ServiceProvider.GetRequiredService<ProductService>();
            await products.UpdateAsync(
                productId,
                new UpdateProductRequest(
                    CategoryId: null,
                    Name: null,
                    NameEn: null,
                    Description: description,
                    Price: null));
        }

        var update = await TakeQueuedUpdateAsync(factory, tenantId);
        var result = await RunWorkerAsync(
            factory,
            tenantId,
            (worker, _) => worker.UpdateCaptionAsync(
                productId,
                update.Revision,
                update.CaptionHash,
                attempt: 0,
                lastError: null),
            logger);
        Assert.False(result.Terminal);
    }

    /// <summary>
    /// Reads the newest queued caption update and removes every queued row of that type, which is what delivery does in
    /// production: coalescing only ever leaves one pending revision per product, so a test that keeps the rows would
    /// silently skip the next edit.
    /// </summary>
    private static async Task<ChannelPostUpdateOutboxPayload> TakeQueuedUpdateAsync(
        CrmApiFactory factory,
        Guid tenantId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var rows = await db.OutboxMessages
            .Where(message => message.Type == OutboxEventTypes.ChannelPostUpdate)
            .ToListAsync();
        var row = Assert.Single(rows);

        db.OutboxMessages.RemoveRange(rows);
        await db.SaveChangesAsync();

        return JsonSerializer.Deserialize<ChannelPostUpdateOutboxPayload>(row.Payload, _payloadJson)!;
    }

    private static async Task<Guid> SeedProductAsync(
        CrmApiFactory factory,
        Guid tenantId,
        string description,
        bool oversizeSpecifications = false,
        long channelRevision = 1,
        bool withPhoto = false)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        Guid? globalCategoryId = null;
        if (oversizeSpecifications)
        {
            globalCategoryId = await db.GlobalCategories
                .Where(category => category.Slug == "other-products")
                .Select(category => category.Id)
                .SingleAsync();
        }

        var category = new Category
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Name = "پوشاک",
            Slug = $"cat-{Guid.NewGuid():N}"[..12],
            SortOrder = 0,
            IsActive = true,
            SpecificationTemplateJson = "[]",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Categories.Add(category);

        var product = new Product
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            CategoryId = category.Id,
            GlobalCategoryId = globalCategoryId,
            Name = "کتان سفید",
            Description = description,
            Price = 500_000m,
            Stock = 5,
            SpecificationsJson = "[]",
            IsActive = true,
            ChannelRevision = channelRevision,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);

        if (oversizeSpecifications)
        {
            for (var index = 1; index <= _customSpecificationCount; index++)
            {
                db.ProductCustomSpecifications.Add(new ProductCustomSpecification
                {
                    TenantId = tenantId,
                    ProductId = product.Id,
                    Title = $"ویژگی {index}",
                    Value = "مقدار شماره یک برای این لباس دست‌دوز",
                    Position = index - 1,
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }
        }

        if (withPhoto)
        {
            // A real file under the configured storage root: the worker opens product images through
            // IFileStorageService, so a row alone would be skipped as «unreadable» and the post would go out as text.
            var storagePath = $"{tenantId}/products/{product.Id}/photo.jpg";
            var absolute = Path.Combine(
                Path.GetTempPath(),
                "crm-test-storage",
                storagePath.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(absolute)!);
            await File.WriteAllBytesAsync(absolute, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);

            db.ProductImages.Add(new ProductImage
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                ProductId = product.Id,
                StoragePath = storagePath,
                SortOrder = 0,
                IsPrimary = true,
            });
        }

        db.ChannelLinks.Add(new ChannelLink
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            ChatId = _chatId,
            Title = "کانال فروشگاه",
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await db.SaveChangesAsync();
        return product.Id;
    }

    private static async Task<T> ReadPostAsync<T>(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        Func<ChannelPost, T> read)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var post = await db.ChannelPosts.AsNoTracking().SingleAsync(candidate => candidate.ProductId == productId);
        return read(post);
    }

    private static async Task<ChannelDispatchResult> RunWorkerAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Func<ChannelPostWorker, CrmDbContext, Task<ChannelDispatchResult>> run,
        ILogger<ChannelPostWorker>? logger = null)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

        // Same worker the outbox resolves. When a test wants the log, the worker is built with the recording logger
        // instead — the rest of its dependencies still come from the real container.
        var worker = logger is null
            ? scope.ServiceProvider.GetRequiredService<ChannelPostWorker>()
            : ActivatorUtilities.CreateInstance<ChannelPostWorker>(scope.ServiceProvider, logger);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await run(worker, db);
    }

    /// <summary>
    /// Rewrites the stamped media intent to <c>false</c> — the shape a single-photo post published before the
    /// <c>HasMedia</c> column existed has after the migration's backfill.
    /// </summary>
    private static async Task FlipHasMediaOffAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var affected = await db.ChannelPosts
            .IgnoreQueryFilters()
            .Where(post => post.ProductId == productId)
            .ExecuteUpdateAsync(setters => setters.SetProperty(post => post.HasMedia, false));
        Assert.Equal(1, affected);
    }

    /// <summary>Removes the image this test wrote under the shared test storage root.</summary>
    private static void DeleteTenantStorage(Guid tenantId)
    {
        var directory = Path.Combine(Path.GetTempPath(), "crm-test-storage", tenantId.ToString());
        if (Directory.Exists(directory))
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    /// <summary>Collects formatted log entries so a test can assert «one warning, naming this post».</summary>
    private sealed class RecordingLogger<T> : ILogger<T>
    {
        public List<(LogLevel Level, string Message)> Messages { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel != LogLevel.None;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            Messages.Add((logLevel, formatter(state, exception)));
    }
}
