using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// v0.4.0 lane B3 — the pure rules behind shop → channel publishing: caption shape, hash stability, the revision
/// and hash guards, album chunking, the retry schedule and the coalescing predicate (v0.4.0-contract §5.2).
/// </summary>
/// <remarks>
/// These rules are the only thing standing between a burst of merchant edits and a burst of Bot API calls, so they
/// are pinned here rather than only exercised through the worker: a regression in the guard would show up in
/// production as duplicated posts, not as a failing endpoint.
/// </remarks>
public sealed class V040b3ChannelPublishRulesTests
{
    [Fact]
    public void The_Publish_Path_Delegates_To_The_One_Composer()
    {
        var product = Product(price: 1_200_000m);
        var shop = Shop();
        const string link = "https://t.me/app?startapp=p1";

        var built = ChannelPublishCaptionBuilder.Build(product, shop, link, hasMedia: true);
        var composed = ChannelPostCaption.Compose(
            ChannelPublishCaptionBuilder.Describe(product, shop, link),
            ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

        // ADR-0020 D1: exactly one place composes a post body. The publish path may not grow a private renderer, and
        // the manual share path may not describe a product differently (§A.1).
        Assert.Equal(composed, built);
    }

    [Fact]
    public void Caption_Hash_Is_Stable_Lowercase_Sha256_Hex_That_Ignores_The_Rotating_Deep_Link()
    {
        var first = Card();
        var second = Card();
        var rotated = Card(link: "https://t.me/x?startapp=shop_a__p_c2lnbmVk");

        // ADR-0020 D1: the deep link is signed per call, so a fresh token must not look like new content — an unchanged
        // card keeps its hash and the worker never re-edits the post.
        Assert.Equal(first.Hash, second.Hash);
        Assert.Equal(first.Hash, rotated.Hash);
        Assert.NotEqual(first.Html, rotated.Html);
        Assert.Equal(64, first.Hash.Length);
        Assert.Equal(first.Hash.ToLowerInvariant(), first.Hash);
        Assert.Matches("^[0-9a-f]{64}$", first.Hash);

        // The hash is over fields, never over the rendered HTML: a presentation tweak must not edit every live post.
        Assert.NotEqual(ChannelPublishCaptionBuilder.Hash(first.Html), first.Hash);
    }

    [Fact]
    public void Any_Channel_Visible_Field_Change_Changes_The_Hash()
    {
        var baseline = Card();
        var renamed = Card(title: "کتان کرم");
        var repriced = Card(price: "۶۵۰٬۰۰۰ تومان");
        var discounted = Card(compareAt: "۷۰۰٬۰۰۰ تومان");
        var respecified = Card(specifications: [new ProductSpecificationDto("جنس", "کتان", null)]);
        var redescribed = Card(description: "لبه‌های دوخته‌شده");

        Assert.NotEqual(baseline.Hash, renamed.Hash);
        Assert.NotEqual(baseline.Hash, repriced.Hash);
        Assert.NotEqual(baseline.Hash, discounted.Hash);
        Assert.NotEqual(baseline.Hash, respecified.Hash);
        Assert.NotEqual(baseline.Hash, redescribed.Hash);
    }

    [Fact]
    public void Build_Uses_The_Text_Limit_For_A_Product_Without_Media()
    {
        var product = Product(price: 1_200_000m);
        var shop = Shop();

        var withMedia = ChannelPublishCaptionBuilder.Build(product, shop, "https://t.me/x", hasMedia: true);
        var withoutMedia = ChannelPublishCaptionBuilder.Build(product, shop, "https://t.me/x", hasMedia: false);

        // A post with and without media renders the same card, so one hash covers both shapes.
        Assert.Equal(withMedia.Html, withoutMedia.Html);
        Assert.Equal(withMedia.Hash, withoutMedia.Hash);
        Assert.False(string.IsNullOrWhiteSpace(withoutMedia.Html));
    }

    [Fact]
    public void ShouldEditCaption_Skips_A_Stale_Revision_And_An_Unchanged_Caption()
    {
        Assert.True(ChannelPublishRules.ShouldEditCaption(2, 1, "new", "old"));
        Assert.False(ChannelPublishRules.ShouldEditCaption(1, 2, "new", "old"));
        Assert.False(ChannelPublishRules.ShouldEditCaption(1, 1, "new", "new"));
        Assert.True(ChannelPublishRules.ShouldEditCaption(3, 3, "newer", "older"));
    }

    [Fact]
    public void ShouldEnqueue_Only_Queues_A_Strictly_Newer_Revision()
    {
        Assert.True(ChannelPublishRules.ShouldEnqueue(4, null));
        Assert.True(ChannelPublishRules.ShouldEnqueue(4, 3));
        Assert.False(ChannelPublishRules.ShouldEnqueue(4, 4));
        Assert.False(ChannelPublishRules.ShouldEnqueue(3, 4));
    }

    [Fact]
    public void Chunk_Splits_An_Album_Into_Groups_Of_Ten_Keeping_Order()
    {
        var photos = Enumerable.Range(1, 25).Select(index => $"photo-{index}").ToList();

        var chunks = ChannelPublishRules.Chunk(photos, ChannelPublishRules.MaxMediaPerGroup);

        Assert.Equal(3, chunks.Count);
        Assert.Equal(10, chunks[0].Count);
        Assert.Equal(10, chunks[1].Count);
        Assert.Equal(5, chunks[2].Count);
        Assert.Equal(photos, chunks.SelectMany(chunk => chunk).ToList());
    }

    [Fact]
    public void Chunk_Handles_Fewer_Items_And_None()
    {
        Assert.Empty(ChannelPublishRules.Chunk(Array.Empty<string>(), ChannelPublishRules.MaxMediaPerGroup));

        var single = ChannelPublishRules.Chunk(new List<string> { "only" }, ChannelPublishRules.MaxMediaPerGroup);
        Assert.Single(single);
        Assert.Equal("only", Assert.Single(single[0]));
    }

    [Fact]
    public void RetryDelayAfter_Follows_The_One_Second_To_Ten_Minute_Schedule_Then_Stops()
    {
        Assert.Equal(TimeSpan.FromSeconds(1), ChannelPublishRules.RetryDelayAfter(1));
        Assert.Equal(TimeSpan.FromSeconds(5), ChannelPublishRules.RetryDelayAfter(2));
        Assert.Equal(TimeSpan.FromSeconds(30), ChannelPublishRules.RetryDelayAfter(3));
        Assert.Equal(TimeSpan.FromMinutes(2), ChannelPublishRules.RetryDelayAfter(4));
        Assert.Equal(TimeSpan.FromMinutes(10), ChannelPublishRules.RetryDelayAfter(5));

        Assert.Null(ChannelPublishRules.RetryDelayAfter(6));
        Assert.Null(ChannelPublishRules.RetryDelayAfter(7));
        Assert.Null(ChannelPublishRules.RetryDelayAfter(0));
        Assert.Equal(6, ChannelPublishRules.MaxAttempts);
    }

    private static ChannelPublishCaption Card(
        string title = "کتان سفید",
        string price = "۵۰۰٬۰۰۰ تومان",
        string? compareAt = null,
        string link = "https://t.me/x",
        ChannelCaptionLabels? labels = null,
        int maxLength = ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
        IReadOnlyList<ProductSpecificationDto>? specifications = null,
        string? description = null,
        bool soldOut = false) =>
        ChannelPostCaption.Compose(
            new ProductCaptionInput(
                title,
                price,
                compareAt,
                soldOut,
                specifications ?? [],
                description,
                link,
                labels ?? ChannelCaptionLabels.Persian),
            maxLength);

    private static Product Product(decimal price) => new()
    {
        Name = "کتان سفید",
        Price = price,
        CompareAtPrice = null,
        DiscountBasePrice = null,
        Stock = 5,
    };

    private static Tenant Shop() => new()
    {
        Name = "فروشگاه آزمایشی",
        Slug = "v040-b3",
        DefaultLanguage = "fa",
        Currency = "IRR",
    };
}
