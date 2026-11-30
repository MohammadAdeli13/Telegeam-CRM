using System.Text.RegularExpressions;
using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Common;

/// <summary>
/// ADR-0003 §3.3: the short id is exactly 22 unpadded base64url characters, round-trips every
/// GUID, and only accepts the canonical encoding of a byte sequence.
/// </summary>
public sealed partial class ProductShortIdTests
{
    [Fact]
    public void Encode_ProducesTwentyTwoUrlSafeCharactersWithoutPadding()
    {
        var token = ProductShortId.Encode(Guid.NewGuid());

        Assert.Equal(22, token.Length);
        Assert.DoesNotContain('=', token);
        Assert.Matches(ShortIdPattern(), token);
    }

    [Fact]
    public void Encode_ThenDecode_RoundTripsRandomGuids()
    {
        for (var i = 0; i < 1000; i++)
        {
            var id = Guid.NewGuid();
            var token = ProductShortId.Encode(id);

            Assert.True(ProductShortId.TryDecode(token, out var decoded));
            Assert.Equal(id, decoded);
        }
    }

    [Theory]
    [InlineData("")]
    [InlineData("abc")]
    [InlineData("012345678901234567890")] // 21 chars
    [InlineData("01234567890123456789012")] // 23 chars
    [InlineData("01234567890123456789+/")] // base64, not base64url
    [InlineData("01234567890123456789==")] // padded
    [InlineData("https://example.com/x")] // path traversal-ish
    public void TryDecode_RejectsMalformedTokens(string token)
    {
        Assert.False(ProductShortId.TryDecode(token, out var id));
        Assert.Equal(Guid.Empty, id);
    }

    [Fact]
    public void TryDecode_NeverAliasesAnotherTokenToTheSameProductId()
    {
        var id = Guid.NewGuid();
        var token = ProductShortId.Encode(id);
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        var rejected = 0;

        foreach (var replacement in alphabet)
        {
            if (replacement == token[21])
            {
                continue;
            }

            var mutated = string.Concat(token.AsSpan(0, 21), replacement.ToString());
            if (ProductShortId.TryDecode(mutated, out var decoded))
            {
                // A different token may describe a different product — never the same one.
                Assert.NotEqual(id, decoded);
            }
            else
            {
                rejected++;
            }
        }

        // The non-canonical trailing-bit variants of the same 16 bytes are rejected outright.
        Assert.True(rejected > 0);
    }

    /// <summary>
    /// The 2 remaining bits of a 16-byte payload leave 4 spare bits in the 22nd character, so 16
    /// distinct tokens decode to the same 16 bytes. Exactly one of them is canonical; the other 15
    /// must be rejected, otherwise many cache keys would resolve to one product (ADR-0003 §3.3).
    /// </summary>
    [Fact]
    public void TryDecode_AcceptsOnlyTheCanonicalTrailingBitVariant()
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        Assert.Equal(64, alphabet.Length);

        var id = Guid.NewGuid();
        var token = ProductShortId.Encode(id);
        var canonicalIndex = alphabet.IndexOf(token[21], StringComparison.Ordinal);
        Assert.True(canonicalIndex >= 0, $"Unexpected trailing character in '{token}'.");

        var rejected = 0;
        for (var index = canonicalIndex & 0x30; index < (canonicalIndex & 0x30) + 16; index++)
        {
            var candidate = string.Concat(token.AsSpan(0, 21), alphabet[index].ToString());

            if (index == canonicalIndex)
            {
                Assert.True(ProductShortId.TryDecode(candidate, out var same));
                Assert.Equal(id, same);
                continue;
            }

            Assert.False(
                ProductShortId.TryDecode(candidate, out _),
                $"Non-canonical variant '{candidate}' of '{token}' was accepted.");
            rejected++;
        }

        Assert.Equal(15, rejected);
    }

    /// <summary>Pins the documented encoding: <c>Base64Url(Guid.ToByteArray())</c>, no padding.</summary>
    [Fact]
    public void Encode_IsTheDocumentedBase64UrlOfTheGuidBytes()
    {
        var id = Guid.Parse("8f14e45f-ceea-467a-9b0b-1a1c3f0a5e21");
        var expected = Convert.ToBase64String(id.ToByteArray())
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');

        Assert.Equal(expected, ProductShortId.Encode(id));
        Assert.Equal(22, expected.Length);
    }

    [Fact]
    public void TryDecode_RejectsNullAndWhitespacePaddedTokens()
    {
        Assert.False(ProductShortId.TryDecode(null, out _));

        var token = ProductShortId.Encode(Guid.NewGuid());
        Assert.False(ProductShortId.TryDecode($" {token}", out _));
        Assert.False(ProductShortId.TryDecode($"{token} ", out _));
    }

    [GeneratedRegex("^[A-Za-z0-9_-]{22}$")]
    private static partial Regex ShortIdPattern();
}
