using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One persisted idempotency reservation: the stored outcome of a previously executed request, keyed by
/// the caller's <c>Idempotency-Key</c> inside a scope (v0.4.0 §2.2).
/// </summary>
/// <remarks>
/// <para>
/// The primary key is <c>(TenantId, Scope, Key)</c>; the composite key is the race guard, so two concurrent
/// requests carrying the same key can never both apply. <see cref="RequestHash"/> is the lowercase SHA-256 of
/// the canonicalised request payload: a different payload under a live key is a caller defect (409), never a
/// silent replay of somebody else's result.
/// </para>
/// <para>
/// Expired rows are swept opportunistically and are safe to delete at any time: an expired key simply behaves
/// like a key that was never used.
/// </para>
/// </remarks>
public class IdempotencyRecord : Entity, ITenantOwned
{
    /// <summary>Tenant that owns the reservation; part of the primary key.</summary>
    public Guid TenantId { get; set; }

    /// <summary>Logical operation family, e.g. <c>orders.bulk-status</c> (max 40 chars).</summary>
    public string Scope { get; set; } = string.Empty;

    /// <summary>Caller-supplied key, validated as <c>^[A-Za-z0-9._:-]{8,128}$</c>.</summary>
    public string Key { get; set; } = string.Empty;

    /// <summary>Lowercase hex SHA-256 of the canonical request payload (64 chars).</summary>
    public string RequestHash { get; set; } = string.Empty;

    /// <summary>HTTP status code of the stored outcome.</summary>
    public int StatusCode { get; set; }

    /// <summary>Serialised response body of the stored outcome (jsonb).</summary>
    public string ResponseJson { get; set; } = "null";

    /// <summary>When the reservation stops being replayable.</summary>
    public DateTimeOffset ExpiresAt { get; set; }
}
