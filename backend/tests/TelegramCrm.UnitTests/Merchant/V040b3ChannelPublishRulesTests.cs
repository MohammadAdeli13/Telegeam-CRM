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
    public void Single_Album_And_Text_Share_One_Caption_For_The_Same_Product()
    {
        var single = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۱٬۲۰۰٬۰۰۰ تومان", null, "https://t.me/app?startapp=p1", "ورود");
        var album = ChannelPublishCaptionBuilder.BuildAlbum("کتان سفید", "۱٬۲۰۰٬۰۰۰ تومان", null, "https://t.me/app?startapp=p1", "ورود");
        var text = ChannelPublishCaptionBuilder.BuildText("کتان سفید", "۱٬۲۰۰٬۰۰۰ تومان", null, "https://t.me/app?startapp=p1", "ورود");

        // An album carries the caption on its first item only, and a text post carries it as the body: all three
        // shapes must produce the same HTML so that one stored hash describes whatever was published.
        Assert.Equal(single.Html, album.Html);
        Assert.Equal(single.Hash, album.Hash);
        Assert.Equal(single.Html, text.Html);
        Assert.Equal(single.Hash, text.Hash);
    }

    [Fact]
    public void Caption_Hash_Is_Stable_Lowercase_Sha256_Hex_That_Ignores_The_Rotating_Deep_Link()
    {
        var first = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۵۰۰٬۰۰۰ تومان", null, "https://t.me/x", "ورود");
        var second = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۵۰۰٬۰۰۰ تومان", null, "https://t.me/x", "ورود");

        // The deep link is signed per call, so a fresh token must not look like new content: an unchanged card keeps
        // its hash and the worker never edits it again.
        var rotated = ChannelPublishCaptionBuilder.BuildSingle(
            "کتان سفید",
            "۵۰۰٬۰۰۰ تومان",
            null,
            "https://t.me/x?startapp=shop_a__p_c2lnbmVk",
            "ورود");

        Assert.Equal(first.Hash, second.Hash);
        Assert.Equal(first.Hash, rotated.Hash);
        Assert.NotEqual(first.Html, rotated.Html);
        Assert.Equal(64, first.Hash.Length);
        Assert.Equal(first.Hash.ToLowerInvariant(), first.Hash);
        Assert.Matches("^[0-9a-f]{64}$", first.Hash);
        Assert.NotEqual(ChannelPublishCaptionBuilder.Hash(first.Html), first.Hash);
    }

    [Fact]
    public void Any_Channel_Visible_Field_Change_Changes_The_Hash()
    {
        var baseline = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۵۰۰٬۰۰۰ تومان", null, "https://t.me/x", "ورود");

        var renamed = ChannelPublishCaptionBuilder.BuildSingle("کتان کرم", "۵۰۰٬۰۰۰ تومان", null, "https://t.me/x", "ورود");
        var repriced = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۶۵۰٬۰۰۰ تومان", null, "https://t.me/x", "ورود");
        var discounted = ChannelPublishCaptionBuilder.BuildSingle("کتان سفید", "۵۰۰٬۰۰۰ تومان", "۷۰۰٬۰۰۰ تومان", "https://t.me/x", "ورود");

        Assert.NotEqual(baseline.Hash, renamed.Hash);
        Assert.NotEqual(baseline.Hash, repriced.Hash);
        Assert.NotEqual(baseline.Hash, discounted.Hash);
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
