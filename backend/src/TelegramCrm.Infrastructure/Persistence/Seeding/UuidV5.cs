using System.Security.Cryptography;
using System.Text;

namespace TelegramCrm.Infrastructure.Persistence.Seeding;

/// <summary>
/// RFC 4122 name-based (version 5, SHA-1) identifiers for the global taxonomy dataset
/// (v0.10.0 contract §1.2). Deterministic across machines and re-seeds so merchant foreign keys survive
/// every seed.
/// </summary>
public static class UuidV5
{
    /// <summary>
    /// The taxonomy namespace: <c>UUIDv5(NIL, "telegram-crm:global-taxonomy")</c>, computed rather than
    /// hard-coded so there is no magic GUID anywhere in the source.
    /// </summary>
    public static readonly Guid GlobalTaxonomyNamespace = Create(Guid.Empty, "telegram-crm:global-taxonomy");

    /// <summary>Computes <c>UUIDv5(namespaceId, name)</c> per RFC 4122 §4.3.</summary>
    public static Guid Create(Guid namespaceId, string name)
    {
        ArgumentNullException.ThrowIfNull(name);

        Span<byte> namespaceBytes = stackalloc byte[16];
        namespaceId.TryWriteBytes(namespaceBytes, bigEndian: true, out _);

        byte[] nameBytes = Encoding.UTF8.GetBytes(name);
        byte[] hashInput = new byte[16 + nameBytes.Length];
        namespaceBytes.CopyTo(hashInput);
        nameBytes.CopyTo(hashInput.AsSpan(16));

        // RFC 4122 §4.3 mandates SHA-1 for name-based version-5 UUIDs; it is not used for security here.
#pragma warning disable CA5350 // Do not use weak cryptographic algorithms
        byte[] sha1 = SHA1.HashData(hashInput);
#pragma warning restore CA5350

        Span<byte> uuidBytes = stackalloc byte[16];
        sha1.AsSpan(0, 16).CopyTo(uuidBytes);
        uuidBytes[6] = (byte)((uuidBytes[6] & 0x0F) | 0x50); // version 5
        uuidBytes[8] = (byte)((uuidBytes[8] & 0x3F) | 0x80); // RFC 4122 variant
        return new Guid(uuidBytes, bigEndian: true);
    }
}
