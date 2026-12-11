using TelegramCrm.Application.Idempotency;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Idempotency;

/// <summary>
/// v0.4.0-contract §2.2 — the key shape is a 400 before anything touches the database, and the payload hash is
/// canonical (member order irrelevant, array order significant) so an honest retry replays and a changed body
/// conflicts.
/// </summary>
public sealed class V040IdempotencyKeyTests
{
    [Theory]
    [InlineData("abcdefgh")]
    [InlineData("orders-bulk-0001")]
    [InlineData("9f0c1c0e-6f1a-4c7b-9c2d-0b6f6f4a1e11")]
    [InlineData("crm:orders.bulk_status:v1_retry")]
    public void NormalizeKey_AcceptsTheDocumentedAlphabet(string key) =>
        Assert.Equal(key, IdempotencyService.NormalizeKey(key));

    [Fact]
    public void NormalizeKey_TrimsSurroundingWhitespace_AndKeepsTheInnerKey()
    {
        Assert.Equal("abcdefgh", IdempotencyService.NormalizeKey("  abcdefgh\r\n"));
    }

    [Fact]
    public void NormalizeKey_AcceptsTheMaximumLength()
    {
        var key = new string('k', 128);

        Assert.Equal(key, IdempotencyService.NormalizeKey(key));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void NormalizeKey_RequiresAKey(string? key)
    {
        var thrown = Assert.Throws<DomainException>(() => IdempotencyService.NormalizeKey(key));
        Assert.Equal("idempotency_key_required", thrown.Code);
    }

    [Theory]
    [InlineData("short")]                          // 5 characters: below the floor
    [InlineData("has space")]                      // not in [A-Za-z0-9._:-]
    [InlineData("slash/key")]                      // not in the alphabet
    [InlineData("کلید-فارسی")]                      // non-ASCII
    [InlineData("key\ninjected")]                  // header-injection shaped
    public void NormalizeKey_RejectsMalformedKeys(string key)
    {
        var thrown = Assert.Throws<DomainException>(() => IdempotencyService.NormalizeKey(key));
        Assert.Equal("idempotency_key_invalid", thrown.Code);
    }

    [Fact]
    public void NormalizeKey_RejectsAKeyAboveTheLengthCeiling() =>
        Assert.Equal(
            "idempotency_key_invalid",
            Assert.Throws<DomainException>(() => IdempotencyService.NormalizeKey(new string('k', 129))).Code);

    [Fact]
    public void HashPayload_IsStableAcrossPropertyOrder()
    {
        var ascendingIds = new[] { 1, 2 };
        var first = IdempotencyService.HashPayload(new { orderIds = ascendingIds, mode = "atomic" });
        var second = IdempotencyService.HashPayload(new { mode = "atomic", orderIds = ascendingIds });

        Assert.Equal(first, second);
        Assert.Equal(64, first.Length);
        Assert.All(first, ch => Assert.True(char.IsAsciiDigit(ch) || (ch >= 'a' && ch <= 'f')));
    }

    [Fact]
    public void HashPayload_KeepsArrayOrderSignificant_AndChangesWithTheBody()
    {
        var ascendingIds = new[] { 1, 2 };
        var descendingIds = new[] { 2, 1 };

        var ascending = IdempotencyService.HashPayload(new { orderIds = ascendingIds });
        var descending = IdempotencyService.HashPayload(new { orderIds = descendingIds });
        var differentMode = IdempotencyService.HashPayload(new { orderIds = ascendingIds, mode = "partial" });

        Assert.NotEqual(ascending, descending);
        Assert.NotEqual(ascending, differentMode);
    }

    [Fact]
    public void HashPayload_IsStableForNestedDictionaries_RegardlessOfInsertionOrder()
    {
        var first = new Dictionary<string, int> { ["b"] = 2, ["a"] = 1, ["c"] = 3 };
        var second = new Dictionary<string, int> { ["c"] = 3, ["a"] = 1, ["b"] = 2 };

        Assert.Equal(IdempotencyService.HashPayload(first), IdempotencyService.HashPayload(second));
    }

    [Fact]
    public void HashPayload_HandlesNullAndRepeatedCallsDeterministically()
    {
        var nullHash = IdempotencyService.HashPayload(null);

        Assert.Equal(nullHash, IdempotencyService.HashPayload(null));
        Assert.Equal(64, nullHash.Length);
        Assert.NotEqual(IdempotencyService.HashPayload(new { mode = "atomic" }), nullHash);
    }
}
