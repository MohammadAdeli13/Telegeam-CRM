using System.Data;
using System.Data.Common;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Idempotency;

/// <summary>The outcome of an idempotent operation.</summary>
/// <param name="StatusCode">HTTP status code produced by the original execution.</param>
/// <param name="Body">The response body, freshly produced or deserialised from the stored outcome.</param>
/// <param name="Replay">True when the action was <em>not</em> executed and a stored outcome was returned.</param>
public sealed record IdempotentResult<T>(int StatusCode, T Body, bool Replay);

/// <summary>
/// Persistent, DB-enforced idempotency for mutating merchant requests (v0.4.0-contract §2.2).
/// </summary>
/// <remarks>
/// <para>
/// The protocol is: one transaction that contains both the caller's operation and the reservation row. A live
/// reservation with an identical payload replays the stored status/body without running the action again; a live
/// reservation with a different payload is a caller defect (<c>409 idempotency_key_reused</c>); an expired row is
/// deleted and treated as new.
/// </para>
/// <para>
/// When two requests race on the same key, both may run their action, but only one can insert the reservation
/// (composite primary key). The loser's transaction is rolled back — including everything it wrote — and its
/// request is answered from the winner's committed row. That is why the reservation row is written at the end
/// of the transaction rather than as a status-0 placeholder.
/// </para>
/// <para>
/// Keys are validated at the boundary (<c>^[A-Za-z0-9._:-]{8,128}$</c>) and payloads are hashed after
/// canonicalisation, so <c>{"a":1,"b":2}</c> and <c>{"b":2,"a":1}</c> share one hash.
/// </para>
/// </remarks>
public sealed class IdempotencyService
{
    /// <summary>Scope of the atomic/partial bulk status endpoint.</summary>
    public const string ScopeOrdersBulkStatus = "orders.bulk-status";

    /// <summary>Scope of the tracking import apply endpoint.</summary>
    public const string ScopeOrdersTrackingImport = "orders.tracking-import";

    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    private const string _uniqueViolationSqlState = "23505";

    /// <summary>The composite primary key of the reservation table; a race on one key violates only this.</summary>
    private const string _reservationConstraint = "PK_IdempotencyRecords";

    /// <summary>Scope of the channel publish endpoint.</summary>
    public const string ScopeChannelPublish = "channel.publish";

    /// <summary>Scope of the campaign create endpoint (v0.6.0-contract §3.4).</summary>
    public const string ScopeCampaignsCreate = "campaigns.create";

    /// <summary>How long a reservation stays replayable.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    /// <summary>How many expired reservations a single call may sweep.</summary>
    public const int MaxPurgePerCall = 200;

    private static readonly Regex _keyShape = new(
        "^[A-Za-z0-9._:-]{8,128}$",
        RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;

    public IdempotencyService(IAppDbContext db, ITenantContext tenantContext, IClock clock)
    {
        _db = db;
        _tenantContext = tenantContext;
        _clock = clock;
    }

    /// <summary>Validates a caller-supplied key shape.</summary>
    /// <exception cref="DomainException"><c>400 idempotency_key_invalid</c> when the key does not match the shape.</exception>
    public static string NormalizeKey(string? key)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new DomainException(
                "idempotency_key_required",
                "Header 'Idempotency-Key' is required for this endpoint.");
        }

        var trimmed = key.Trim();
        if (!_keyShape.IsMatch(trimmed))
        {
            throw new DomainException(
                "idempotency_key_invalid",
                "Header 'Idempotency-Key' must be 8..128 characters of [A-Za-z0-9._:-].",
                new Dictionary<string, object?> { ["idempotencyKey"] = trimmed });
        }

        return trimmed;
    }

    /// <summary>
    /// Lowercase SHA-256 hex of the canonicalised payload: object members sorted by name at every depth, array
    /// order preserved, JSON primitives written as-is.
    /// </summary>
    public static string HashPayload(object? payload)
    {
        if (payload is null)
        {
            return Sha256Hex("null");
        }

        try
        {
            var node = JsonSerializer.SerializeToNode(payload, _json);
            return Sha256Hex(Canonicalize(node));
        }
        catch (NotSupportedException)
        {
            // A payload that cannot be projected to JSON still deserves a stable hash for this request.
            return Sha256Hex(payload.ToString() ?? string.Empty);
        }
    }

    /// <summary>
    /// Executes <paramref name="action"/> at most once per <c>(tenant, scope, key)</c> and returns its outcome.
    /// </summary>
    /// <param name="scope">Logical operation family, e.g. <see cref="ScopeOrdersBulkStatus"/>.</param>
    /// <param name="key">The caller's <c>Idempotency-Key</c> header.</param>
    /// <param name="requestPayload">The request body used for the payload hash.</param>
    /// <param name="action">The operation; it runs in the same transaction as the reservation.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="DomainException">
    /// <c>idempotency_key_required</c>, <c>idempotency_key_invalid</c> (400) or <c>idempotency_key_reused</c> (409).
    /// </exception>
    public async Task<IdempotentResult<T>> ExecuteAsync<T>(
        string scope,
        string? key,
        object? requestPayload,
        Func<CancellationToken, Task<(int StatusCode, T Body)>> action,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(action);

        var normalizedKey = NormalizeKey(key);
        var tenantId = RequireTenantId();
        var requestHash = HashPayload(requestPayload);
        var now = _clock.UtcNow;

        if (!IsRelational())
        {
            return await ExecuteWithoutTransactionAsync(
                tenantId,
                scope,
                normalizedKey,
                requestHash,
                now,
                action,
                cancellationToken).ConfigureAwait(false);
        }

        var ownsTransaction = _db.Database.CurrentTransaction is null;
        var transaction = ownsTransaction
            ? await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : _db.Database.CurrentTransaction!;

        try
        {
            var existing = await ReadForUpdateAsync(tenantId, scope, normalizedKey, transaction, cancellationToken)
                .ConfigureAwait(false);

            if (existing is not null)
            {
                if (existing.ExpiresAt > now)
                {
                    return Replay<T>(existing, requestHash);
                }

                await _db.IdempotencyRecords
                    .Where(r => r.TenantId == tenantId && r.Scope == scope && r.Key == normalizedKey)
                    .ExecuteDeleteAsync(cancellationToken)
                    .ConfigureAwait(false);
            }

            var (statusCode, body) = await action(cancellationToken).ConfigureAwait(false);

            _db.IdempotencyRecords.Add(new IdempotencyRecord
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                Scope = scope,
                Key = normalizedKey,
                RequestHash = requestHash,
                StatusCode = statusCode,
                ResponseJson = JsonSerializer.Serialize(body, _json),
                ExpiresAt = now.Add(Lifetime),
                CreatedAt = now,
                UpdatedAt = now,
            });
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (ownsTransaction)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }

            await PurgeExpiredAsync(now, cancellationToken).ConfigureAwait(false);
            return new IdempotentResult<T>(statusCode, body, Replay: false);
        }
        catch (DbUpdateException ex) when (ownsTransaction && IsIdempotencyKeyRace(ex))
        {
            // Another request won the race: our whole unit of work (the action included) is discarded.
            await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);

            var winner = await ReadAsync(tenantId, scope, normalizedKey, cancellationToken).ConfigureAwait(false)
                ?? throw new DomainException(
                    "idempotency_conflict",
                    "The same Idempotency-Key was used concurrently; retry the request.");

            return Replay<T>(winner, requestHash);
        }
        finally
        {
            if (ownsTransaction)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    private async Task<IdempotentResult<T>> ExecuteWithoutTransactionAsync<T>(
        Guid tenantId,
        string scope,
        string key,
        string requestHash,
        DateTimeOffset now,
        Func<CancellationToken, Task<(int StatusCode, T Body)>> action,
        CancellationToken cancellationToken)
    {
        var existing = await _db.IdempotencyRecords
            .FirstOrDefaultAsync(r => r.TenantId == tenantId && r.Scope == scope && r.Key == key, cancellationToken)
            .ConfigureAwait(false);

        if (existing is not null)
        {
            if (existing.ExpiresAt > now)
            {
                return Replay<T>(existing, requestHash);
            }

            _db.IdempotencyRecords.Remove(existing);
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        var (statusCode, body) = await action(cancellationToken).ConfigureAwait(false);

        _db.IdempotencyRecords.Add(new IdempotencyRecord
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            Scope = scope,
            Key = key,
            RequestHash = requestHash,
            StatusCode = statusCode,
            ResponseJson = JsonSerializer.Serialize(body, _json),
            ExpiresAt = now.Add(Lifetime),
            CreatedAt = now,
            UpdatedAt = now,
        });
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return new IdempotentResult<T>(statusCode, body, Replay: false);
    }

    private static IdempotentResult<T> Replay<T>(IdempotencyRecord row, string requestHash)
    {
        if (!string.Equals(row.RequestHash, requestHash, StringComparison.Ordinal))
        {
            throw new DomainException(
                "idempotency_key_reused",
                "This Idempotency-Key was already used with a different request payload.",
                new Dictionary<string, object?> { ["idempotencyKey"] = row.Key });
        }

        var body = JsonSerializer.Deserialize<T>(row.ResponseJson, _json)
            ?? throw new DomainException(
                "idempotency_replay_unavailable",
                "The stored outcome of this Idempotency-Key could not be replayed.");

        return new IdempotentResult<T>(row.StatusCode, body, Replay: true);
    }

    private async Task<IdempotencyRecord?> ReadForUpdateAsync(
        Guid tenantId,
        string scope,
        string key,
        IDbContextTransaction transaction,
        CancellationToken cancellationToken)
    {
        var connection = _db.Database.GetDbConnection();
        if (connection.State != ConnectionState.Open)
        {
            await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        }

        await using var command = connection.CreateCommand();
        command.Transaction = transaction.GetDbTransaction();
        command.CommandText =
            """
            SELECT "Id", "TenantId", "Scope", "Key", "RequestHash", "StatusCode", "ResponseJson", "ExpiresAt"
            FROM "IdempotencyRecords"
            WHERE "TenantId" = @tenantId AND "Scope" = @scope AND "Key" = @key
            FOR UPDATE
            """;

        AddParameter(command, "tenantId", tenantId);
        AddParameter(command, "scope", scope);
        AddParameter(command, "key", key);

        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            return null;
        }

        return new IdempotencyRecord
        {
            Id = reader.GetGuid(0),
            TenantId = reader.GetGuid(1),
            Scope = reader.GetString(2),
            Key = reader.GetString(3),
            RequestHash = reader.GetString(4),
            StatusCode = reader.GetInt32(5),
            ResponseJson = reader.GetString(6),
            ExpiresAt = reader.GetFieldValue<DateTimeOffset>(7),
        };
    }

    private async Task<IdempotencyRecord?> ReadAsync(
        Guid tenantId,
        string scope,
        string key,
        CancellationToken cancellationToken) =>
        await _db.IdempotencyRecords
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.TenantId == tenantId && r.Scope == scope && r.Key == key, cancellationToken)
            .ConfigureAwait(false);

    private async Task PurgeExpiredAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        await _db.IdempotencyRecords
            .Where(r => r.ExpiresAt <= now)
            .OrderBy(r => r.ExpiresAt)
            .Take(MaxPurgePerCall)
            .ExecuteDeleteAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    private static void AddParameter(DbCommand command, string name, object value)
    {
        var parameter = command.CreateParameter();
        parameter.ParameterName = name;
        parameter.Value = value;
        command.Parameters.Add(parameter);
    }

    /// <summary>
    /// True only when the rejected statement was the reservation insert itself. Matching «any 23505» (as the older
    /// code did) turned an unrelated integrity violation raised *inside* the action into a misleading
    /// <c>409 idempotency_conflict</c>, and answered it from a row that no winner ever wrote.
    /// </summary>
    private static bool IsIdempotencyKeyRace(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: _uniqueViolationSqlState } violation
        && violation.Message.Contains(_reservationConstraint, StringComparison.Ordinal);

    private bool IsRelational() =>
        !string.Equals(
            _db.Database.ProviderName,
            "Microsoft.EntityFrameworkCore.InMemory",
            StringComparison.Ordinal);

    private Guid RequireTenantId() =>
        _tenantContext.TenantId
        ?? throw new UnauthorizedAccessException("The merchant token carries no shop.");

    private static string Canonicalize(JsonNode? node) => node switch
    {
        null => "null",
        JsonObject obj => CanonicalizeObject(obj),
        JsonArray array => CanonicalizeArray(array),
        _ => node.ToJsonString(_json),
    };

    private static string CanonicalizeObject(JsonObject obj)
    {
        var builder = new StringBuilder("{");
        var first = true;

        foreach (var property in obj.OrderBy(p => p.Key, StringComparer.Ordinal))
        {
            if (!first)
            {
                builder.Append(',');
            }

            first = false;
            builder.Append(JsonSerializer.Serialize(property.Key, _json));
            builder.Append(':');
            builder.Append(Canonicalize(property.Value));
        }

        return builder.Append('}').ToString();
    }

    private static string CanonicalizeArray(JsonArray array)
    {
        var builder = new StringBuilder("[");

        for (var i = 0; i < array.Count; i++)
        {
            if (i > 0)
            {
                builder.Append(',');
            }

            builder.Append(Canonicalize(array[i]));
        }

        return builder.Append(']').ToString();
    }

    private static string Sha256Hex(string value) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(value)));
}
