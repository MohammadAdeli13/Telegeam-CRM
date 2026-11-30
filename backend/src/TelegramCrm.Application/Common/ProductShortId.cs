using System.Buffers.Text;

namespace TelegramCrm.Application.Common;

/// <summary>
/// The canonical 22-character URL-safe product reference used in Telegram Mini App deep links
/// (ADR-0003 §3.3): <c>Base64Url(Guid 16 bytes)</c>, no padding.
/// </summary>
/// <remarks>
/// Only the server encodes/decodes. A TypeScript implementation would silently disagree with
/// .NET's mixed-endian <see cref="Guid.ToByteArray()"/> layout, so clients must treat the token as
/// an opaque string and pass it back verbatim.
/// </remarks>
public static class ProductShortId
{
    /// <summary>Exact length of a short id: 16 bytes → 24 base64 chars → 22 without padding.</summary>
    public const int Length = 22;

    /// <summary>Encodes <paramref name="productId"/> as 22 unpadded base64url characters.</summary>
    public static string Encode(Guid productId) =>
        Base64Url.EncodeToString(productId.ToByteArray());

    /// <summary>
    /// Decodes a short id. Rejects anything that is not exactly 22 url-safe base64 characters
    /// or that does not re-encode to the input (the 2 spare bits at the end have four encodings
    /// for the same 16 bytes; only the canonical one is accepted).
    /// </summary>
    public static bool TryDecode(string? token, out Guid productId)
    {
        productId = Guid.Empty;

        if (token is null || token.Length != Length)
        {
            return false;
        }

        byte[] bytes;
        try
        {
            bytes = Base64Url.DecodeFromChars(token);
        }
        catch (FormatException)
        {
            return false;
        }

        if (bytes.Length != 16)
        {
            return false;
        }

        var decoded = new Guid(bytes);
        if (!string.Equals(Encode(decoded), token, StringComparison.Ordinal))
        {
            return false;
        }

        productId = decoded;
        return true;
    }
}
