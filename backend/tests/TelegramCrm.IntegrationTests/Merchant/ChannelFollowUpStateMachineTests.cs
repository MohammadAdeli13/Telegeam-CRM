using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

/// <summary>
/// Contract §A.6 — the follow-up state machine, one row of the table per test case, driven end-to-end against real
/// PostgreSQL 16 through the real services (product update → outbox → worker → Bot API fake).
/// </summary>
/// <remarks>
/// «caption only» is a post whose composed body fits its budget; «caption + follow-up» is a post whose body overflowed
/// and whose remainder lives in a second message. The table's four caption transitions plus «post deleted by the
/// merchant» are the only legal moves; every one of them is asserted at the message level, and the both→both row also
/// asserts the order of the two Bot API calls, because §A.6 requires the caption to be edited first.
/// </remarks>
public sealed class ChannelFollowUpStateMachineTests
{
    private const long _chatId = -1005550001111L;

    private static readonly JsonSerializerOptions _payloadJson = new(JsonSerializerDefaults.Web);

    /// <summary>Markers the assertions look for: the edited description must appear in, and the old one must not.</summary>
    private const string _oldMarker = "اول";
    private const string _newMarker = "دوم";

    private const int _oversizeDescriptionLength = 3790;

    private static string OversizeDescription(string marker) => marker + " " + new string('ت', _oversizeDescriptionLength);

    private const string _shortDescription = "دوخت دستی با نخ ابریشمی";

    public enum Shape
    {
        CaptionOnly,
        CaptionAndFollowUp,
    }

    private static string DescriptionFor(Shape shape, string marker) =>
        shape == Shape.CaptionOnly ? $"{marker} {_shortDescription}" : OversizeDescription(marker);

    /// <summary>
    /// Fourteen custom specification rows: enough that a 3 790-character description pushes the body past the
    /// 4 096 text budget, while a short description still fits it comfortably. v0.11.0 §4.6 sources captions
    /// from ProductCustomSpecifications (other-products leaf), never from the legacy SpecificationsJson column.
    /// </summary>
    private const int _customSpecificationCount = 14;

    [PostgresTheory]
    [InlineData(Shape.CaptionOnly, Shape.CaptionOnly)]
    [InlineData(Shape.CaptionOnly, Shape.CaptionAndFollowUp)]
    [InlineData(Shape.CaptionAndFollowUp, Shape.CaptionOnly)]
    [InlineData(Shape.CaptionAndFollowUp, Shape.CaptionAndFollowUp)]
    public async Task CaptionTransition_FollowsTheContractTable(Shape from, Shape to)
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000301);
        var productId = await SeedProductAsync(
            factory,
            merchant.TenantId,
            DescriptionFor(from, _oldMarker),
            _customSpecificationCount);

        // --- Publish in the «from» shape ---------------------------------------------------------------
        await PublishAsync(factory, merchant.TenantId, productId, revision: 1);

        var published = factory.TelegramSender.ChannelFollowUps.ToArray();
        var publishedFollowUpId = await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId);

        if (from == Shape.CaptionOnly)
        {
            Assert.Empty(published);
            Assert.Null(publishedFollowUpId);
        }
        else
        {
            var sent = Assert.Single(published);
            Assert.Equal(sent.MessageId, publishedFollowUpId);
            Assert.Equal(TelegramParseMode.Html, sent.ParseMode); // §A.6: the follow-up carries blockquote markup
        }

        // --- Edit into the «to» shape ------------------------------------------------------------------
        await EditDescriptionAsync(factory, merchant.TenantId, productId, DescriptionFor(to, _newMarker));

        var status = await ReadPostAsync(factory, merchant.TenantId, productId, post => post.Status);
        Assert.Equal(ChannelPost.StatusEdited, status);
        Assert.Equal(2L, await ReadPostAsync(factory, merchant.TenantId, productId, post => post.PublishedRevision));

        // Every row edits the caption itself, and always before it touches the follow-up.
        Assert.NotEmpty(factory.TelegramSender.ChannelEdits);
        var captionEdit = factory.TelegramSender.ChannelEdits[^1];

        switch (to)
        {
            case Shape.CaptionOnly:
                {
                    Assert.Contains(_shortDescription, captionEdit.CaptionHtml, StringComparison.Ordinal);
                    Assert.DoesNotContain(
                        factory.TelegramSender.ChannelFollowUps,
                        sent => sent.Text.Contains(_newMarker, StringComparison.Ordinal));
                    Assert.Empty(factory.TelegramSender.ChannelFollowUpEdits);
                    Assert.Null(await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

                    if (from == Shape.CaptionAndFollowUp)
                    {
                        // caption + follow-up → caption only: the leftover message is deleted, not orphaned.
                        var deleted = Assert.Single(factory.TelegramSender.ChannelDeletes);
                        Assert.Equal(publishedFollowUpId, deleted.MessageId);
                        Assert.Empty(factory.TelegramSender.LiveChannelFollowUps);
                    }
                    else
                    {
                        Assert.Empty(factory.TelegramSender.ChannelDeletes);
                    }

                    break;
                }

            case Shape.CaptionAndFollowUp:
                {
                    Assert.True(
                        ChannelPostCaption.VisibleLength(captionEdit.CaptionHtml) <= ChannelPublishCaptionBuilder.MaxTextCaptionLength,
                        "the caption edit exceeds the text budget");

                    var followUpId = await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId);
                    Assert.NotNull(followUpId);

                    if (from == Shape.CaptionOnly)
                    {
                        // caption only → caption + follow-up: a new message is sent and its id is stamped.
                        Assert.Single(factory.TelegramSender.ChannelFollowUps);
                        var sent = factory.TelegramSender.ChannelFollowUps[^1];
                        Assert.Equal(sent.MessageId, followUpId);
                        Assert.Contains(_newMarker, sent.Text, StringComparison.Ordinal);
                        Assert.Empty(factory.TelegramSender.ChannelFollowUpEdits);
                        Assert.Empty(factory.TelegramSender.ChannelDeletes);
                    }
                    else
                    {
                        // caption + follow-up → caption + follow-up: rewritten in place, never re-sent.
                        Assert.Single(factory.TelegramSender.ChannelFollowUps);
                        var rewritten = Assert.Single(factory.TelegramSender.ChannelFollowUpEdits);
                        Assert.Equal(publishedFollowUpId, rewritten.MessageId);
                        Assert.Equal(publishedFollowUpId, followUpId);
                        Assert.Contains(_newMarker, rewritten.Text, StringComparison.Ordinal);
                        Assert.DoesNotContain(_oldMarker, rewritten.Text, StringComparison.Ordinal);
                        Assert.Empty(factory.TelegramSender.ChannelDeletes);
                        Assert.Single(factory.TelegramSender.LiveChannelFollowUps);
                    }

                    break;
                }

            default:
                throw new InvalidOperationException($"Unhandled target shape {to}.");
        }

        // §A.6: when both messages are touched, the caption goes first so the reader never sees a stale price next to
        // fresh specifications.
        var log = factory.TelegramSender.CallLog;
        if (log.Contains("follow-up-edit", StringComparer.Ordinal))
        {
            Assert.True(
                log.ToList().IndexOf("caption-edit") < log.ToList().IndexOf("follow-up-edit"),
                $"the caption must be edited before its follow-up: [{string.Join(", ", log)}]");
        }
    }

    /// <summary>
    /// §A.6, last row: the merchant deletes the post, so the worker re-creates it. The new row must carry the new
    /// follow-up id and the bumped revision — never the id of the message that belonged to the deleted post.
    /// </summary>
    [PostgresFact]
    public async Task DeletedPost_IsRecreated_WithAClearedAndThenRestampedFollowUpId()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000302);
        var productId = await SeedProductAsync(
            factory,
            merchant.TenantId,
            OversizeDescription(_oldMarker),
            _customSpecificationCount);

        await PublishAsync(factory, merchant.TenantId, productId, revision: 1);

        var firstFollowUp = Assert.Single(factory.TelegramSender.ChannelFollowUps);
        Assert.Equal(
            firstFollowUp.MessageId,
            await ReadPostAsync(factory, merchant.TenantId, productId, post => post.FollowUpMessageId));

        // The merchant removes the post row; the product stays live and gets a new flat revision.
        await DeletePostAsync(factory, merchant.TenantId, productId);
        Assert.Empty(await ReadPostsAsync(factory, merchant.TenantId, productId));

        await PublishAsync(factory, merchant.TenantId, productId, revision: 2);

        var recreated = Assert.Single(await ReadPostsAsync(factory, merchant.TenantId, productId));
        Assert.Equal(ChannelPost.StatusPublished, recreated.Status);
        Assert.Equal(2, recreated.PublishedRevision);
        Assert.NotEqual(default, recreated.CreatedAt);
        Assert.NotEqual(default, recreated.UpdatedAt);

        // A second message, a second id: the cleared stamp is what keeps the worker from editing the dead message.
        Assert.Equal(2, factory.TelegramSender.ChannelFollowUps.Count);
        var secondFollowUp = factory.TelegramSender.ChannelFollowUps[1];
        Assert.NotEqual(firstFollowUp.MessageId, secondFollowUp.MessageId);
        Assert.Equal(secondFollowUp.MessageId, recreated.FollowUpMessageId);
        Assert.Empty(factory.TelegramSender.ChannelFollowUpEdits);
        Assert.Empty(factory.TelegramSender.ChannelDeletes);
    }

    // ----------------------------------------------------------------------------------------------------------------
    // Helpers: the same producer → outbox → worker chain the outbox processor runs in production.
    // ----------------------------------------------------------------------------------------------------------------

    private static async Task PublishAsync(CrmApiFactory factory, Guid tenantId, Guid productId, long revision)
    {
        var result = await RunWorkerAsync(
            factory,
            tenantId,
            (worker, _) => worker.PublishAsync(productId, revision, attempt: 0, lastError: null));
        Assert.False(result.Terminal);
    }

    private static async Task EditDescriptionAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        string description)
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
                lastError: null));
        Assert.False(result.Terminal);
    }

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
        int customSpecificationCount)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var otherProductsId = await db.GlobalCategories
            .Where(category => category.Slug == "other-products")
            .Select(category => category.Id)
            .SingleAsync();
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
            GlobalCategoryId = otherProductsId,
            Name = "کتان سفید",
            Description = description,
            Price = 500_000m,
            Stock = 5,
            SpecificationsJson = "[]",
            IsActive = true,
            ChannelRevision = 1, // a product is created at revision 1, so the first caption edit makes it 2
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);

        for (var index = 1; index <= customSpecificationCount; index++)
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
        Func<ChannelPost, T> read) =>
        read(Assert.Single(await ReadPostsAsync(factory, tenantId, productId)));

    private static async Task<List<ChannelPost>> ReadPostsAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.ChannelPosts
            .AsNoTracking()
            .Where(post => post.ProductId == productId)
            .ToListAsync();
    }

    private static async Task DeletePostAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        await db.ChannelPosts
            .Where(post => post.ProductId == productId)
            .ExecuteDeleteAsync();
    }

    private static async Task<ChannelDispatchResult> RunWorkerAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Func<ChannelPostWorker, CrmDbContext, Task<ChannelDispatchResult>> run)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var worker = scope.ServiceProvider.GetRequiredService<ChannelPostWorker>();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await run(worker, db);
    }
}
