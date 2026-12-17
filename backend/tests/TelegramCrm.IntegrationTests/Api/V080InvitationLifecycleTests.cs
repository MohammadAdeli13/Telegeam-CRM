using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.8.0-contract §8.5 N7-N12: the invitation state machine observed from the wire.
/// Every case drives the real HTTP surface; the database is read (and, for caps, seeded) through the
/// factory's scoped <see cref="CrmDbContext"/> under a system-tenant scope.
/// </summary>
public sealed class V080InvitationLifecycleTests : IClassFixture<CrmApiFactory>
{
    /// <summary>Deterministic user ids (§5.1 style); distinct ranges per case so one fixture database stays clean.</summary>
    private const long _baseTelegramUserId = 920100;

    private const string _invitationLinkMarker = "?startapp=inv_";

    private static readonly string[] _ordersManagePermissions = { "orders.manage" };

    private static readonly string[] _injectedCreatePermissions = { "orders.manage", "*" };

    private static readonly string[] _retiredPatchPermissions =
        { "orders.manage", "staff.manage.legacy", "products.archive" };

    private readonly CrmApiFactory _factory;

    public V080InvitationLifecycleTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // ---------------------------------------------------------------- N7

    [PostgresFact]
    public async Task N7_InvitationOracle()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId);
        var consumer = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 1);
        var previewer = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 2);
        var accepter = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 3);

        // 1. unknown: a well-formed 43-char token that was never minted.
        var unknownToken = new string('A', 43);

        // 2. expired: minted, then its ExpiresAt is moved into the past.
        var (expiredId, expiredToken) = await CreateInvitationAsync(owner.Client);
        await ExpireInvitationAsync(owner.TenantId, expiredId);

        // 3. revoked: minted, then revoked through the API.
        var (revokedId, revokedToken) = await CreateInvitationAsync(owner.Client);
        using (var revoke = await owner.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/staff/invitations/{revokedId}", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NoContent, revoke.StatusCode);
        }

        // 4. consumed: minted, then redeemed once by an unrelated authenticated user.
        var (_, consumedToken) = await CreateInvitationAsync(owner.Client);
        var (consumedStatus, consumedBody) = await AcceptAsync(consumer, consumedToken);
        Assert.Equal(HttpStatusCode.OK, consumedStatus);
        Assert.Equal("MerchantStaff", SuccessRole(consumedBody));

        var tokens = new[] { unknownToken, expiredToken, revokedToken, consumedToken };
        var labels = new[] { "unknown", "expired", "revoked", "consumed" };

        var previewBodies = new List<string>();
        var acceptBodies = new List<string>();

        for (var i = 0; i < tokens.Length; i++)
        {
            var (previewStatus, previewBody) = await PreviewAsync(previewer, tokens[i]);
            Assert.Equal(HttpStatusCode.Forbidden, previewStatus);
            Assert.Equal("invitation_invalid_or_expired", ErrorCode(previewBody));
            previewBodies.Add(previewBody);

            var (acceptStatus, acceptBody) = await AcceptAsync(accepter, tokens[i]);
            Assert.Equal(HttpStatusCode.Forbidden, acceptStatus);
            Assert.Equal("invitation_invalid_or_expired", ErrorCode(acceptBody));
            acceptBodies.Add(acceptBody);
        }

        // The four causes must be indistinguishable: one body, field for field. `instance` mirrors the request
        // path (ProblemDetails semantics) and therefore carries the token the caller already supplied, so it is
        // excluded from the comparison; every other member — code, title, detail, status — must match byte for byte.
        var normalized = tokens
            .Select((_, i) => NormalizedErrorBody(previewBodies[i]))
            .Concat(tokens.Select((_, i) => NormalizedErrorBody(acceptBodies[i])))
            .Distinct(StringComparer.Ordinal)
            .ToList();

        Assert.True(
            normalized.Count == 1,
            $"The four dead-token causes produced {normalized.Count} distinct bodies:\n"
            + string.Join("\n---\n", normalized)
            + "\nlabels: " + string.Join(",", labels));

        // One body for four causes is the security requirement, so nothing about the shop may appear either.
        foreach (var body in previewBodies.Concat(acceptBodies))
        {
            Assert.DoesNotContain(owner.TenantId.ToString(), body, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Shop shop-", body, StringComparison.Ordinal);
            Assert.DoesNotContain(expiredToken, body, StringComparison.Ordinal);
            Assert.DoesNotContain("tenantId", body, StringComparison.Ordinal);
            Assert.DoesNotContain("shopName", body, StringComparison.Ordinal);
        }
    }

    // ---------------------------------------------------------------- N8

    [PostgresFact]
    public async Task N8_DoubleRedemptionRace()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 20);
        var first = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 21);
        var second = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 22);

        var (invitationId, token) = await CreateInvitationAsync(owner.Client);

        var staffBefore = await CountStaffAsync(owner.TenantId);

        // Two different authenticated users race for one single-use secret, unbounded by any cap.
        var race = await Task.WhenAll(AcceptAsync(first, token), AcceptAsync(second, token));

        var winners = race.Count(r => r.Status == HttpStatusCode.OK);
        var losers = race.Where(r => r.Status != HttpStatusCode.OK).ToList();

        Assert.True(
            winners == 1,
            $"Expected exactly one 200 from two concurrent accepts, got {winners}. Bodies: "
            + string.Join(" | ", race.Select(r => $"{(int)r.Status} {r.Body}")));

        Assert.Single(losers);
        Assert.Equal(HttpStatusCode.Forbidden, losers[0].Status);
        Assert.Equal("invitation_invalid_or_expired", ErrorCode(losers[0].Body));

        var staffAfter = await CountStaffAsync(owner.TenantId);
        Assert.Equal(staffBefore + 1, staffAfter);

        var row = await LoadInvitationAsync(owner.TenantId, invitationId);
        Assert.NotNull(row);
        Assert.NotNull(row!.AcceptedAt);
        Assert.NotNull(row.AcceptedByUserId);

        var member = await LoadStaffMembershipAsync(owner.TenantId, row.AcceptedByUserId!.Value);
        Assert.NotNull(member);
        var winnerTelegramUserId = await LoadTelegramUserIdAsync(row.AcceptedByUserId.Value);
        Assert.True(
            winnerTelegramUserId is (_baseTelegramUserId + 21) or (_baseTelegramUserId + 22),
            $"The redemption was recorded against an unexpected user ({winnerTelegramUserId}).");
    }

    // ---------------------------------------------------------------- N9

    [PostgresFact]
    public async Task N9_OwnerRedeemsOwnInvite()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 40);
        var (invitationId, token) = await CreateInvitationAsync(owner.Client);

        var (status, body) = await AcceptAsync(owner.Client, token);

        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal("cannot_accept_own_invitation", ErrorCode(body));

        // The claim must have rolled back: the owner's insert violated UNIQUE (TenantId, UserId) and the
        // transaction released AcceptedAt.
        var row = await LoadInvitationAsync(owner.TenantId, invitationId);
        Assert.NotNull(row);
        Assert.Null(row!.AcceptedAt);
        Assert.Null(row.AcceptedByUserId);

        // and the owner is still the only membership of the shop
        Assert.Equal(0, await CountStaffAsync(owner.TenantId));
    }

    // ---------------------------------------------------------------- N10

    [PostgresFact]
    public async Task N10_AlreadyMemberRedemption()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 60);
        var existing = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 61);
        var fresh = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 62);

        var (_, firstToken) = await CreateInvitationAsync(owner.Client);
        var (firstStatus, firstBody) = await AcceptAsync(existing, firstToken);
        Assert.Equal(HttpStatusCode.OK, firstStatus);
        Assert.Equal("MerchantStaff", SuccessRole(firstBody));

        var (secondInvitationId, secondToken) = await CreateInvitationAsync(owner.Client);
        var (secondStatus, secondBody) = await AcceptAsync(existing, secondToken);

        Assert.Equal(HttpStatusCode.Conflict, secondStatus);
        Assert.Equal("already_shop_member", ErrorCode(secondBody));

        var row = await LoadInvitationAsync(owner.TenantId, secondInvitationId);
        Assert.NotNull(row);
        Assert.Null(row!.AcceptedAt);
        Assert.Null(row.AcceptedByUserId);

        // The failed redemption must not burn the link: another user still redeems the same row.
        var (freshStatus, freshBody) = await AcceptAsync(fresh, secondToken);
        Assert.Equal(HttpStatusCode.OK, freshStatus);
        Assert.Equal("MerchantStaff", SuccessRole(freshBody));
        Assert.Equal(2, await CountStaffAsync(owner.TenantId));
    }

    // ---------------------------------------------------------------- N11

    [PostgresFact]
    public async Task N11_CapBypassByVolume()
    {
        // ---- (a) 20 active staff seats, the 21st accept is refused.
        var staffOwner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 80);
        var seededStaffUserIds = Enumerable.Range(0, 20)
            .Select(i => (long)(_baseTelegramUserId + 81 + i))
            .ToArray();
        await SeedStaffAsync(staffOwner.TenantId, seededStaffUserIds);
        Assert.Equal(20, await CountStaffAsync(staffOwner.TenantId));

        var (overCapInvitationId, overCapToken) = await CreateInvitationAsync(staffOwner.Client);
        var latecomer = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 78);
        var (overCapStatus, overCapBody) = await AcceptAsync(latecomer, overCapToken);

        Assert.Equal(HttpStatusCode.Conflict, overCapStatus);
        Assert.Equal("staff_limit_reached", ErrorCode(overCapBody));
        Assert.Equal(20, await CountStaffAsync(staffOwner.TenantId));

        var overCapRow = await LoadInvitationAsync(staffOwner.TenantId, overCapInvitationId);
        Assert.NotNull(overCapRow);
        Assert.Null(overCapRow!.AcceptedAt);
        Assert.Null(overCapRow.AcceptedByUserId);

        // ---- (b) 20 open invitations, the 21st create is refused.
        var inviteOwner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 220);
        var inviteOwnerUserId = await OwnerUserIdAsync(inviteOwner.TenantId);
        await SeedOpenInvitationsAsync(inviteOwner.TenantId, inviteOwnerUserId, 20);
        Assert.Equal(20, await CountOpenInvitationsAsync(inviteOwner.TenantId));

        using (var capped = await inviteOwner.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/staff/invitations", UriKind.Relative),
                   new { permissions = _ordersManagePermissions, label = "21st", expiresInDays = 7 }))
        {
            var cappedBody = await capped.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Conflict, capped.StatusCode);
            Assert.Equal("invitation_limit_reached", ErrorCode(cappedBody));
        }

        Assert.Equal(20, await CountOpenInvitationsAsync(inviteOwner.TenantId));

        // ---- (c) 19 seats + 20 concurrent accepts: exactly one 200, nineteen 409.
        var raceOwner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 260);
        var raceSeeded = Enumerable.Range(0, 19)
            .Select(i => (long)(_baseTelegramUserId + 261 + i))
            .ToArray();
        await SeedStaffAsync(raceOwner.TenantId, raceSeeded);
        Assert.Equal(19, await CountStaffAsync(raceOwner.TenantId));

        var raceTokens = new List<string>();
        for (var i = 0; i < 20; i++)
        {
            var (_, token) = await CreateInvitationAsync(raceOwner.Client);
            raceTokens.Add(token);
        }

        Assert.Equal(20, raceTokens.Count);

        var racers = new List<HttpClient>();
        for (var i = 0; i < 20; i++)
        {
            racers.Add(await CreateAuthOnlyClientAsync(_baseTelegramUserId + 280 + i));
        }

        var results = await Task.WhenAll(
            raceTokens.Select((token, i) => AcceptAsync(racers[i], token)));

        var accepted = results.Count(r => r.Status == HttpStatusCode.OK);
        var refused = results.Where(r => r.Status == HttpStatusCode.Conflict).ToList();

        Assert.True(
            accepted == 1,
            $"Expected exactly one seat to be granted from 20 concurrent accepts with one free seat, got {accepted}. "
            + string.Join(" | ", results.Select(r => $"{(int)r.Status} {ErrorCode(r.Body)}")));
        Assert.Equal(19, refused.Count);
        Assert.All(refused, r => Assert.Equal("staff_limit_reached", ErrorCode(r.Body)));

        Assert.Equal(20, await CountStaffAsync(raceOwner.TenantId));
    }

    // ---------------------------------------------------------------- N12

    [PostgresFact]
    public async Task N12_UnknownCodeInjection()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 320);
        var staffClient = await CreateAuthOnlyClientAsync(_baseTelegramUserId + 321);

        var (_, token) = await CreateInvitationAsync(owner.Client);
        var (accepted, acceptedBody) = await AcceptAsync(staffClient, token);
        Assert.Equal(HttpStatusCode.OK, accepted);
        Assert.Equal("MerchantStaff", SuccessRole(acceptedBody));

        var staffUserId = await StaffUserIdAsync(owner.Client, _baseTelegramUserId + 321);
        var invitationsBefore = await CountInvitationsAsync(owner.TenantId);
        var permissionsBefore = await StaffPermissionsJsonAsync(owner.TenantId, staffUserId);

        // (1) create with one valid and one non-catalogue code.
        using (var created = await owner.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/staff/invitations", UriKind.Relative),
                   new { permissions = _injectedCreatePermissions, label = "injection", expiresInDays = 7 }))
        {
            var body = await created.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.BadRequest, created.StatusCode);
            Assert.Equal("validation_error", ErrorCode(body));

            var unknown = UnknownCodes(body);
            Assert.Contains("*", unknown);
            Assert.DoesNotContain("orders.manage", unknown);
        }

        Assert.Equal(invitationsBefore, await CountInvitationsAsync(owner.TenantId));

        // (2) patch an existing member with a retired code.
        using (var patched = await PatchStaffAsync(
                   owner.Client,
                   staffUserId,
                   _retiredPatchPermissions))
        {
            var body = await patched.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.BadRequest, patched.StatusCode);
            Assert.Equal("validation_error", ErrorCode(body));

            var unknown = UnknownCodes(body);
            Assert.Contains("staff.manage.legacy", unknown);
            Assert.Contains("products.archive", unknown);
            Assert.DoesNotContain("orders.manage", unknown);
            Assert.Equal(2, unknown.Count);
        }

        Assert.Equal(permissionsBefore, await StaffPermissionsJsonAsync(owner.TenantId, staffUserId));
    }

    // ---------------------------------------------------------------- HTTP helpers

    private async Task<HttpClient> CreateAuthOnlyClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        using var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        var loginBody = await login.Content.ReadAsStringAsync();
        Assert.True(
            login.StatusCode == HttpStatusCode.OK,
            $"Login for {telegramUserId} failed ({(int)login.StatusCode}): {loginBody}");

        using var doc = JsonDocument.Parse(loginBody);
        var accessToken = doc.RootElement.GetProperty("accessToken").GetString();
        Assert.False(string.IsNullOrWhiteSpace(accessToken));

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        return client;
    }

    private static async Task<(Guid Id, string Token)> CreateInvitationAsync(
        HttpClient ownerClient,
        params string[] permissions)
    {
        var codes = permissions.Length == 0 ? _ordersManagePermissions : permissions;

        using var response = await ownerClient.PostAsJsonAsync(
            new Uri("/api/v1/merchant/staff/invitations", UriKind.Relative),
            new { permissions = codes, label = "QA invite", expiresInDays = 7 });

        var body = await response.Content.ReadAsStringAsync();
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Invitation create failed ({(int)response.StatusCode}): {body}");

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        var invitationId = root.GetProperty("invitation").GetProperty("id").GetGuid();
        var link = root.GetProperty("link").GetString();

        Assert.False(string.IsNullOrWhiteSpace(link));
        Assert.DoesNotContain("token", root.GetProperty("invitation").EnumerateObject().Select(p => p.Name));

        var markerIndex = link!.IndexOf(_invitationLinkMarker, StringComparison.Ordinal);
        Assert.True(markerIndex >= 0, $"Invitation link is missing '{_invitationLinkMarker}': {link}");

        var token = link[(markerIndex + _invitationLinkMarker.Length)..];

        Assert.Equal(43, token.Length);
        Assert.All(token, c => Assert.True(
            char.IsAsciiLetterOrDigit(c) || c == '-' || c == '_',
            $"Invitation token contains a non-base64url character: '{c}'"));

        return (invitationId, token);
    }

    private static async Task<(HttpStatusCode Status, string Body)> PreviewAsync(HttpClient client, string token)
    {
        using var response = await client.GetAsync(
            new Uri($"/api/v1/invitations/{token}/preview", UriKind.Relative));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    private static async Task<(HttpStatusCode Status, string Body)> AcceptAsync(HttpClient client, string token)
    {
        using var response = await client.PostAsync(
            new Uri($"/api/v1/invitations/{token}/accept", UriKind.Relative),
            content: null);
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    private static Task<HttpResponseMessage> PatchStaffAsync(
        HttpClient client,
        Guid userId,
        IEnumerable<string> permissions)
    {
        var request = new HttpRequestMessage(
            HttpMethod.Patch,
            new Uri($"/api/v1/merchant/staff/{userId}", UriKind.Relative))
        {
            Content = JsonContent.Create(new { permissions }),
        };

        return client.SendAsync(request);
    }

    // ---------------------------------------------------------------- JSON helpers

    private static string ErrorCode(string body)
    {
        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.TryGetProperty("code", out var code) ? code.GetString() ?? string.Empty : string.Empty;
    }

    private static List<string> UnknownCodes(string body)
    {
        using var doc = JsonDocument.Parse(body);
        Assert.True(
            doc.RootElement.TryGetProperty("details", out var details),
            $"validation_error body has no `details` object: {body}");
        Assert.True(
            details.TryGetProperty("unknownCodes", out var codes),
            $"validation_error body has no `details.unknownCodes`: {body}");

        return codes.EnumerateArray().Select(c => c.GetString() ?? string.Empty).ToList();
    }

    private static string SuccessRole(string body)
    {
        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.GetProperty("role").GetString() ?? string.Empty;
    }

    /// <summary>
    /// Field-for-field fingerprint of an error body, excluding <c>instance</c> (ProblemDetails mirrors the
    /// request path there, and the path necessarily contains the token the caller just sent).
    /// </summary>
    private static string NormalizedErrorBody(string body)
    {
        using var doc = JsonDocument.Parse(body);
        var pairs = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var property in doc.RootElement.EnumerateObject())
        {
            if (property.NameEquals("instance"))
            {
                continue;
            }

            pairs[property.Name] = property.Value.GetRawText();
        }

        var builder = new StringBuilder();
        foreach (var (key, value) in pairs)
        {
            builder.Append(key).Append('=').Append(value).Append('\n');
        }

        return builder.ToString();
    }

    private static async Task<Guid> StaffUserIdAsync(HttpClient ownerClient, long telegramUserId)
    {
        using var response = await ownerClient.GetAsync(new Uri("/api/v1/merchant/staff", UriKind.Relative));
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Staff list failed ({(int)response.StatusCode}): {body}");

        using var doc = JsonDocument.Parse(body);
        foreach (var member in doc.RootElement.EnumerateArray())
        {
            if (member.GetProperty("telegramUserId").GetInt64() == telegramUserId)
            {
                return member.GetProperty("userId").GetGuid();
            }
        }

        Assert.Fail($"Telegram user {telegramUserId} is not present in the staff list: {body}");
        return Guid.Empty;
    }

    // ---------------------------------------------------------------- database helpers

    private async Task<Guid> OwnerUserIdAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantMembers
            .IgnoreQueryFilters()
            .Where(m => m.TenantId == tenantId && m.Role == MemberRole.MerchantOwner)
            .Select(m => m.UserId)
            .FirstAsync();
    }

    private async Task<int> CountStaffAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantMembers
            .IgnoreQueryFilters()
            .CountAsync(m => m.TenantId == tenantId && m.Role == MemberRole.MerchantStaff);
    }

    private async Task<int> CountInvitationsAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantInvitations
            .IgnoreQueryFilters()
            .CountAsync(i => i.TenantId == tenantId);
    }

    private async Task<int> CountOpenInvitationsAsync(Guid tenantId)
    {
        var now = DateTimeOffset.UtcNow;

        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantInvitations
            .IgnoreQueryFilters()
            .CountAsync(i => i.TenantId == tenantId
                             && i.AcceptedAt == null
                             && i.RevokedAt == null
                             && i.ExpiresAt > now);
    }

    private async Task<TenantInvitation?> LoadInvitationAsync(Guid tenantId, Guid invitationId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantInvitations
            .AsNoTracking()
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(i => i.Id == invitationId);
    }

    private async Task<TenantMember?> LoadStaffMembershipAsync(Guid tenantId, Guid userId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantMembers
            .AsNoTracking()
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(m => m.TenantId == tenantId && m.UserId == userId);
    }

    private async Task<string> StaffPermissionsJsonAsync(Guid tenantId, Guid userId)
    {
        var member = await LoadStaffMembershipAsync(tenantId, userId);
        Assert.NotNull(member);
        return member!.PermissionsJson;
    }

    private async Task<long> LoadTelegramUserIdAsync(Guid userId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => u.TelegramUserId)
            .FirstAsync();
    }

    /// <summary>Moves one invitation's expiry into the past so the "expired" cause is reachable without waiting.</summary>
    private async Task ExpireInvitationAsync(Guid tenantId, Guid invitationId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var row = await db.TenantInvitations
            .IgnoreQueryFilters()
            .FirstAsync(i => i.Id == invitationId);

        // CK_TenantInvitations_ExpiresAfterCreated requires ExpiresAt > CreatedAt, so the row is aged as a whole:
        // created eight days ago, expired one day ago.
        var now = DateTimeOffset.UtcNow;
        row.CreatedAt = now.AddDays(-8);
        row.ExpiresAt = now.AddDays(-1);
        row.UpdatedAt = now;

        await db.SaveChangesAsync();
    }

    /// <summary>Bulk-seeds active <c>MerchantStaff</c> seats, one <c>SaveChanges</c> (§3.4 caps are service-side only).</summary>
    private async Task SeedStaffAsync(Guid tenantId, IReadOnlyList<long> telegramUserIds)
    {
        var now = DateTimeOffset.UtcNow;

        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        foreach (var telegramUserId in telegramUserIds)
        {
            var user = new User
            {
                TelegramUserId = telegramUserId,
                FirstName = "Seeded",
                LastName = "Staff",
                CreatedAt = now,
                UpdatedAt = now,
            };

            db.Users.Add(user);
            db.TenantMembers.Add(new TenantMember
            {
                TenantId = tenantId,
                UserId = user.Id,
                Role = MemberRole.MerchantStaff,
                PermissionsJson = "[\"orders.manage\"]",
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        await db.SaveChangesAsync();
    }

    /// <summary>Bulk-seeds <paramref name="count"/> open invitations (future expiry, no revoke, no accept).</summary>
    private async Task SeedOpenInvitationsAsync(Guid tenantId, Guid createdByUserId, int count)
    {
        var now = DateTimeOffset.UtcNow;

        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        for (var i = 0; i < count; i++)
        {
            db.TenantInvitations.Add(new TenantInvitation
            {
                TenantId = tenantId,
                TokenHash = NewTokenHash(),
                PermissionsJson = "[\"orders.manage\"]",
                ExpiresAt = now.AddDays(7),
                CreatedByUserId = createdByUserId,
                Label = $"seeded-{i}",
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        await db.SaveChangesAsync();
    }

    /// <summary>64 lowercase hex characters — CK_TenantInvitations_TokenHash_Hex64 is the database invariant.</summary>
    private static string NewTokenHash() =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Guid.NewGuid().ToString("N"))))
            .ToLowerInvariant();
}
