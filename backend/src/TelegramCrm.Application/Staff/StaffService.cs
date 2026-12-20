using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Staff;

/// <summary>
/// Staff and invitation management (v0.8.0-contract §6). Every rule that protects the owner's surface lives here or in
/// the authorization layer of the API; this class never trusts a role, a tenant or a permission from the request body.
/// </summary>
public sealed partial class StaffService : IStaffService
{
    /// <summary>Maximum active staff rows per shop (§3.4, owner decision Q3).</summary>
    internal const int MaxActiveStaff = 20;

    /// <summary>Maximum open invitations per shop (§3.4, owner decision Q3).</summary>
    internal const int MaxOpenInvitations = 20;

    /// <summary>Default invitation lifetime in days (owner decision Q2).</summary>
    internal const int DefaultExpiryDays = 7;

    /// <summary>Lower bound of the invitation lifetime in days (owner decision Q2).</summary>
    internal const int MinExpiryDays = 1;

    /// <summary>Upper bound of the invitation lifetime in days (owner decision Q2).</summary>
    internal const int MaxExpiryDays = 30;

    /// <summary>Longest accepted <see cref="TenantInvitation.Label"/> (§3.2).</summary>
    internal const int MaxLabelLength = 60;

    /// <summary>Random bytes behind one token: 32 bytes → 43 unpadded base64url characters (D7).</summary>
    private const int _tokenBytes = 32;

    /// <summary>The single wire code every dead-token cause collapses into (§4.4): unknown, expired, revoked, consumed.</summary>
    private const string _invalidTokenCode = "invitation_invalid_or_expired";

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ITenantContext _tenantContext;
    private readonly ISystemTenantSetter _tenantSetter;
    private readonly ILogger<StaffService> _logger;

    public StaffService(
        IAppDbContext db,
        IClock clock,
        ITenantContext tenantContext,
        ISystemTenantSetter tenantSetter,
        ILogger<StaffService> logger)
    {
        _db = db;
        _clock = clock;
        _tenantContext = tenantContext;
        _tenantSetter = tenantSetter;
        _logger = logger;
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<StaffMemberDto>> ListMembersAsync(CancellationToken cancellationToken = default)
    {
        var members = await _db.TenantMembers
            .AsNoTracking()
            .OrderBy(m => m.Role)
            .ThenBy(m => m.CreatedAt)
            .Select(m => new { m.UserId, m.Role, m.PermissionsJson, m.CreatedAt, m.AccessExpiresAtUtc })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var userIds = members.Select(m => m.UserId).ToList();
        var users = await _db.Users
            .AsNoTracking()
            .Where(u => userIds.Contains(u.Id))
            .Select(u => new { u.Id, u.TelegramUserId, u.Username, u.FirstName, u.LastName })
            .ToDictionaryAsync(u => u.Id, cancellationToken)
            .ConfigureAwait(false);

        var result = new List<StaffMemberDto>(members.Count);
        foreach (var member in members)
        {
            users.TryGetValue(member.UserId, out var user);
            var isOwner = member.Role == MemberRole.MerchantOwner;
            var expiresAt = member.AccessExpiresAtUtc;
            result.Add(new StaffMemberDto(
                member.UserId,
                user?.TelegramUserId ?? 0,
                user?.Username,
                BuildDisplayName(user?.FirstName, user?.LastName, user?.Username, user?.TelegramUserId),
                member.Role.ToString(),
                isOwner ? PermissionCatalog.All : ReadPermissions(member.PermissionsJson),
                member.CreatedAt,
                isOwner,
                expiresAt,
                expiresAt is not null && expiresAt <= _clock.UtcNow));
        }

        return result;
    }

    /// <inheritdoc />
    public async Task<(InvitationDto Invitation, string Token)> CreateInvitationAsync(
        CreateInvitationRequest request,
        Guid createdByUserId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var tenantId = _tenantContext.TenantId
            ?? throw new DomainException("not_a_tenant_member", "The caller has no active shop.");

        // Invitations always expire exactly 24 hours from creation (§3.2 axis 4); AccessDurationDays governs the
        // accepted member's access window, not the invitation's own lifetime.
        var accessDurationDays = request.AccessDurationDays;
        if (accessDurationDays is not null && (accessDurationDays < 1 || accessDurationDays > 3650))
        {
            throw new DomainException(
                "validation_error",
                $"accessDurationDays must be between 1 and 3650.",
                new Dictionary<string, object?> { ["field"] = "accessDurationDays" });
        }

        var label = request.Label?.Trim();
        if (label is { Length: 0 })
        {
            label = null;
        }

        if (label is not null && label.Length > MaxLabelLength)
        {
            throw new DomainException(
                "validation_error",
                $"label must be at most {MaxLabelLength} characters.",
                new Dictionary<string, object?> { ["field"] = "label" });
        }

        var submitted = request.Permissions ?? [];
        var unknownCodes = submitted.Where(code => !PermissionCatalog.IsKnown(code)).Distinct(StringComparer.Ordinal).ToList();
        if (unknownCodes.Count > 0)
        {
            throw new DomainException(
                "validation_error",
                "One or more permission codes are not part of the catalogue.",
                new Dictionary<string, object?> { ["unknownCodes"] = unknownCodes });
        }

        var permissions = PermissionCatalog.Normalize(submitted);
        var now = _clock.UtcNow;
        var token = CreateToken();
        var permissionsJson = JsonSerializer.Serialize(permissions);

        var invitation = new TenantInvitation
        {
            TenantId = tenantId,
            TokenHash = HashToken(token),
            PermissionsJson = permissionsJson,
            ExpiresAt = now.AddHours(24),
            AccessDurationDays = accessDurationDays,
            CreatedByUserId = createdByUserId,
            Label = label,
            CreatedAt = now,
            UpdatedAt = now,
        };

        await using var transaction = await BeginTransactionIfRelationalAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await LockTenantRowAsync(tenantId, cancellationToken).ConfigureAwait(false);

            var openInvitations = await _db.TenantInvitations
                .CountAsync(
                    i => i.AcceptedAt == null && i.RevokedAt == null && i.ExpiresAt > now,
                    cancellationToken)
                .ConfigureAwait(false);

            if (openInvitations >= MaxOpenInvitations)
            {
                throw new DomainException(
                    "invitation_limit_reached",
                    $"A shop may keep at most {MaxOpenInvitations} open invitations.");
            }

            _db.TenantInvitations.Add(invitation);
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            }

            _db.ChangeTracker.Clear();
            throw;
        }

        LogInvitationCreated(invitation.Id, tenantId, createdByUserId);

        return (ToDto(invitation, now), token);
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<InvitationDto>> ListInvitationsAsync(CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;
        var rows = await _db.TenantInvitations
            .AsNoTracking()
            .Where(i => i.AcceptedAt == null && i.RevokedAt == null)
            .OrderByDescending(i => i.CreatedAt)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows.Select(i => ToDto(i, now)).ToList();
    }

    /// <inheritdoc />
    public async Task RevokeInvitationAsync(Guid invitationId, CancellationToken cancellationToken = default)
    {
        var invitation = await _db.TenantInvitations
            .FirstOrDefaultAsync(i => i.Id == invitationId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("not_found", "No such invitation exists in this shop.");

        if (invitation.RevokedAt is not null || invitation.AcceptedAt is not null)
        {
            // Idempotent by design (§6.2): a second revoke, or a revoke of a consumed invitation, changes nothing and
            // still answers 204 — the owner's intent ("this link must not work") is already satisfied.
            return;
        }

        invitation.RevokedAt = _clock.UtcNow;
        invitation.UpdatedAt = invitation.RevokedAt.Value;
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<StaffMemberDto> UpdatePermissionsAsync(
        Guid userId,
        UpdateStaffPermissionsRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var submitted = request.Permissions ?? [];
        var unknownCodes = submitted.Where(code => !PermissionCatalog.IsKnown(code)).Distinct(StringComparer.Ordinal).ToList();
        if (unknownCodes.Count > 0)
        {
            throw new DomainException(
                "validation_error",
                "One or more permission codes are not part of the catalogue.",
                new Dictionary<string, object?> { ["unknownCodes"] = unknownCodes });
        }

        var member = await _db.TenantMembers
            .FirstOrDefaultAsync(m => m.UserId == userId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("not_found", "No such member exists in this shop.");

        if (member.Role == MemberRole.MerchantOwner)
        {
            throw new DomainException("cannot_modify_owner", "The owner's access cannot be changed.");
        }

        var priorExpiresAt = member.AccessExpiresAtUtc;
        var wasExpired = priorExpiresAt is not null && priorExpiresAt <= _clock.UtcNow;

        // AccessDurationMode: null/unchanged = leave expiry as-is; unlimited = clear expiry;
        // days_from_now = set AccessExpiresAtUtc = now + AccessDurationDays (1..3650).
        var mode = string.IsNullOrWhiteSpace(request.AccessDurationMode) ? null : request.AccessDurationMode;
        switch (mode)
        {
            case null or "unchanged":
                // leave AccessExpiresAtUtc untouched
                break;
            case "unlimited":
                member.AccessExpiresAtUtc = null;
                break;
            case "days_from_now":
                var days = request.AccessDurationDays;
                if (days is null or < 1 or > 3650)
                {
                    throw new DomainException(
                        "validation_error",
                        "accessDurationDays must be between 1 and 3650 when mode is days_from_now.",
                        new Dictionary<string, object?> { ["field"] = "accessDurationDays" });
                }
                member.AccessExpiresAtUtc = _clock.UtcNow.AddDays(days.Value);
                break;
            default:
                throw new DomainException(
                    "validation_error",
                    $"Unknown accessDurationMode '{request.AccessDurationMode}'.",
                    new Dictionary<string, object?> { ["field"] = "accessDurationMode" });
        }

        // A genuinely expired member must consume a seat again when this PATCH makes them active.
        var now = _clock.UtcNow;
        var willBeActive = member.AccessExpiresAtUtc is null || member.AccessExpiresAtUtc > now;
        var permissions = PermissionCatalog.Normalize(submitted);
        member.PermissionsJson = JsonSerializer.Serialize(permissions);
        member.UpdatedAt = now;

        if (wasExpired && willBeActive)
        {
            await using var transaction = await BeginTransactionIfRelationalAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await LockTenantRowAsync(member.TenantId, cancellationToken).ConfigureAwait(false);

                var activeCount = await _db.TenantMembers
                    .IgnoreQueryFilters()
                    .CountAsync(
                        m => m.TenantId == member.TenantId
                            && m.Role == MemberRole.MerchantStaff
                            && (m.AccessExpiresAtUtc == null || m.AccessExpiresAtUtc > now),
                        cancellationToken)
                    .ConfigureAwait(false);
                if (activeCount >= MaxActiveStaff)
                {
                    throw new DomainException(
                        "staff_limit_reached",
                        $"A shop may keep at most {MaxActiveStaff} active staff members.",
                        new Dictionary<string, object?> { ["field"] = "userId" });
                }

                await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                if (transaction is not null)
                {
                    await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch
            {
                if (transaction is not null)
                {
                    await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                }
                _db.ChangeTracker.Clear();
                throw;
            }
        }
        else
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return await BuildMemberDtoAsync(member, cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task DeleteMemberAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var member = await _db.TenantMembers
            .FirstOrDefaultAsync(m => m.UserId == userId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("not_found", "No such member exists in this shop.");

        if (member.Role == MemberRole.MerchantOwner)
        {
            throw new DomainException("cannot_modify_owner", "The owner's access cannot be changed.");
        }

        _db.TenantMembers.Remove(member);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<InvitationPreviewDto> PreviewInvitationAsync(
        string token,
        Guid callerUserId,
        CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;

        // Ordering is a security requirement (§4.4): the token's own state is decided first, so a dead token can never
        // answer a question about membership or ownership.
        var invitation = await FindLiveInvitationAsync(token, now, tracking: false, cancellationToken).ConfigureAwait(false);

        var shopName = await _db.Tenants
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(t => t.Id == invitation.TenantId)
            .Select(t => t.Name)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? string.Empty;

        var alreadyMember = await _db.TenantMembers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(m => m.TenantId == invitation.TenantId && m.UserId == callerUserId, cancellationToken)
            .ConfigureAwait(false);

        return new InvitationPreviewDto(
            shopName,
            invitation.Label,
            ReadPermissions(invitation.PermissionsJson),
            invitation.ExpiresAt,
            alreadyMember);
    }

    /// <inheritdoc />
    public async Task<AcceptInvitationResponse> AcceptInvitationAsync(
        string token,
        Guid callerUserId,
        CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;

        // (1) token state — the anti-oracle ordering of §4.4 (PR-1 requirement 2).
        var invitation = await FindLiveInvitationAsync(token, now, tracking: false, cancellationToken).ConfigureAwait(false);

        var isOwnerOfTargetShop = await _db.TenantMembers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(
                m => m.TenantId == invitation.TenantId
                    && m.UserId == callerUserId
                    && m.Role == MemberRole.MerchantOwner,
                cancellationToken)
            .ConfigureAwait(false);
        if (isOwnerOfTargetShop)
        {
            throw new DomainException("cannot_accept_own_invitation", "The owner cannot accept an invitation to his own shop.");
        }

        var alreadyMember = await _db.TenantMembers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .AnyAsync(m => m.TenantId == invitation.TenantId && m.UserId == callerUserId, cancellationToken)
            .ConfigureAwait(false);
        if (alreadyMember)
        {
            throw new DomainException("already_shop_member", "The caller is already a member of this shop.");
        }

        var permissionsJson = invitation.PermissionsJson;

        await using var transaction = await BeginTransactionIfRelationalAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await LockTenantRowAsync(invitation.TenantId, cancellationToken).ConfigureAwait(false);

            var activeStaff = await _db.TenantMembers
                .IgnoreQueryFilters()
                .CountAsync(
                    m => m.TenantId == invitation.TenantId
                        && m.Role == MemberRole.MerchantStaff
                        && (m.AccessExpiresAtUtc == null || m.AccessExpiresAtUtc > now),
                    cancellationToken)
                .ConfigureAwait(false);
            if (activeStaff >= MaxActiveStaff)
            {
                throw new DomainException(
                    "staff_limit_reached",
                    $"A shop may keep at most {MaxActiveStaff} active staff members.");
            }

            // The claim is the authority, not the SELECT above: exactly one row may transition open → accepted. A lost
            // race (a second accept from the same link) affects zero rows and is indistinguishable from a dead token.
            var claimed = await _db.TenantInvitations
                .IgnoreQueryFilters()
                .Where(i => i.Id == invitation.Id
                    && i.AcceptedAt == null
                    && i.RevokedAt == null
                    && i.ExpiresAt > now)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(i => i.AcceptedAt, now)
                        .SetProperty(i => i.AcceptedByUserId, callerUserId)
                        .SetProperty(i => i.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            if (claimed != 1)
            {
                throw new DomainException(_invalidTokenCode, "This invitation link is no longer valid.");
            }

            // The write scope comes from the persisted row, never from the request (§4.2). Set immediately before the
            // insert so the global query filter and the tenant guard see the target tenant for this unit of work.
            _tenantSetter.SetSystemTenant(invitation.TenantId);

            _db.TenantMembers.Add(new TenantMember
            {
                TenantId = invitation.TenantId,
                UserId = callerUserId,
                Role = MemberRole.MerchantStaff,
                PermissionsJson = permissionsJson,
                // §3.2 axis 4: the invitation's AccessDurationDays becomes the member's access window.
                AccessExpiresAtUtc = invitation.AccessDurationDays is null
                    ? null
                    : now.AddDays(invitation.AccessDurationDays.Value),
                CreatedAt = now,
                UpdatedAt = now,
            });

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
            }

            _db.ChangeTracker.Clear();
            throw;
        }

        LogInvitationAccepted(invitation.Id, callerUserId, invitation.TenantId);

        return new AcceptInvitationResponse(
            invitation.TenantId,
            MemberRole.MerchantStaff.ToString(),
            ReadPermissions(permissionsJson));
    }

    /// <summary>
    /// The one place a token is turned into a live invitation row. Returns the row only when it exists, is unexpired,
    /// unrevoked and unconsumed; every other cause collapses into the same code so the four states are indistinguishable
    /// on the wire (§4.4).
    /// </summary>
    private async Task<TenantInvitation> FindLiveInvitationAsync(
        string? token,
        DateTimeOffset now,
        bool tracking,
        CancellationToken cancellationToken)
    {
        if (!IsWellFormedToken(token))
        {
            throw new DomainException(_invalidTokenCode, "This invitation link is no longer valid.");
        }

        var hash = HashToken(token!);
        var query = _db.TenantInvitations.IgnoreQueryFilters().AsQueryable();
        if (!tracking)
        {
            query = query.AsNoTracking();
        }

        var invitation = await query
            .FirstOrDefaultAsync(i => i.TokenHash == hash, cancellationToken)
            .ConfigureAwait(false);

        if (invitation is null
            || invitation.RevokedAt is not null
            || invitation.AcceptedAt is not null
            || invitation.ExpiresAt <= now)
        {
            throw new DomainException(_invalidTokenCode, "This invitation link is no longer valid.");
        }

        return invitation;
    }

    private async Task<StaffMemberDto> BuildMemberDtoAsync(TenantMember member, CancellationToken cancellationToken)
    {
        var user = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == member.UserId)
            .Select(u => new { u.TelegramUserId, u.Username, u.FirstName, u.LastName })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var isOwner = member.Role == MemberRole.MerchantOwner;
        var expiresAt = member.AccessExpiresAtUtc;
        return new StaffMemberDto(
            member.UserId,
            user?.TelegramUserId ?? 0,
            user?.Username,
            BuildDisplayName(user?.FirstName, user?.LastName, user?.Username, user?.TelegramUserId),
            member.Role.ToString(),
            isOwner ? PermissionCatalog.All : ReadPermissions(member.PermissionsJson),
            member.CreatedAt,
            isOwner,
            expiresAt,
            expiresAt is not null && expiresAt <= _clock.UtcNow);
    }

    private async Task LockTenantRowAsync(Guid tenantId, CancellationToken cancellationToken)
    {
        if (!IsRelational)
        {
            return;
        }

        // The caps are service-level rules (§3.4 keeps no database constraint behind them), so the only way two
        // concurrent creates or accepts cannot both pass the count is to serialise them on the tenant row itself.
        await _db.Database
            .ExecuteSqlAsync($"SELECT 1 FROM \"Tenants\" WHERE \"Id\" = {tenantId} FOR UPDATE", cancellationToken)
            .ConfigureAwait(false);
    }

    private bool IsRelational =>
        _db.Database.ProviderName?.Contains("InMemory", StringComparison.Ordinal) != true;

    private async Task<Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction?> BeginTransactionIfRelationalAsync(
        CancellationToken cancellationToken)
    {
        return IsRelational
            ? await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
            : null;
    }

    private static InvitationDto ToDto(TenantInvitation invitation, DateTimeOffset now) =>
        new(
            invitation.Id,
            invitation.Label,
            ReadPermissions(invitation.PermissionsJson),
            invitation.CreatedAt,
            invitation.ExpiresAt,
            invitation.ExpiresAt <= now ? "expired" : "open");

    private static IReadOnlyList<string> ReadPermissions(string? permissionsJson)
    {
        if (string.IsNullOrWhiteSpace(permissionsJson))
        {
            return [];
        }

        try
        {
            var codes = JsonSerializer.Deserialize<List<string>>(permissionsJson);
            return codes is null ? [] : PermissionCatalog.Normalize(codes);
        }
        catch (JsonException)
        {
            // A malformed column value grants nothing instead of failing the whole listing.
            return [];
        }
    }

    private static string BuildDisplayName(string? firstName, string? lastName, string? username, long? telegramUserId)
    {
        var name = string.Join(' ', new[] { firstName, lastName }.Where(part => !string.IsNullOrWhiteSpace(part)));
        if (!string.IsNullOrWhiteSpace(name))
        {
            return name;
        }

        return string.IsNullOrWhiteSpace(username) ? (telegramUserId?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? string.Empty) : username!;
    }

    private static string CreateToken()
    {
        var bytes = RandomNumberGenerator.GetBytes(_tokenBytes);
        return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    /// <summary>Lowercase hex SHA-256 of the UTF-8 token — the only form the database ever sees (§3.2).</summary>
    private static string HashToken(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();

    private static bool IsWellFormedToken(string? token)
    {
        if (token is null || token.Length != MiniAppLinkBuilder.InvitationTokenLength)
        {
            return false;
        }

        foreach (var character in token)
        {
            if (!char.IsAsciiLetterOrDigit(character) && character is not '-' and not '_')
            {
                return false;
            }
        }

        return true;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Staff invitation {InvitationId} created for shop {TenantId} by user {CreatedByUserId}.")]
    private partial void LogInvitationCreated(Guid invitationId, Guid tenantId, Guid createdByUserId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "Invitation {InvitationId} accepted by user {UserId} for shop {TenantId}.")]
    private partial void LogInvitationAccepted(Guid invitationId, Guid userId, Guid tenantId);
}
