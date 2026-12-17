using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.8.0-contract §8.5 N13/N14/N15/N17 — the secrecy and limiter half of the PR-1 gate.
/// Every case attacks the running host over real HTTP and inspects what the wave *emits* (bodies, logs,
/// limiter verdicts) rather than what it grants; a correct status code with a leaking body or log line is
/// still a successful attack (§4.4).
/// </summary>
/// <remarks>
/// N17 is implemented in its equivalent form, which §8.5 states explicitly: the promise under test is that the
/// owner plane survives while every staff member loses authority. Applying the migration <c>Down</c> would require
/// a destructive throwaway database inside a test fixture; deleting the staff member's <c>TenantMembers</c> row
/// produces exactly the post-rollback authority state (no row ⇒ no permissions under default-deny, owner implicit)
/// while touching only data this fixture created. The migration's own Up/Down symmetry is covered by the
/// migration tests, so this file asserts the behavioural half: owner 2xx, staff 403.
/// </remarks>
public sealed class V080SecrecyAndRateLimitTests : IClassFixture<CrmApiFactory>
{
    /// <summary>Deterministic user-id range owned by this class, disjoint from the other v0.8.0 suites.</summary>
    private const long _baseTelegramUserId = 930100;

    private const string _invitationLinkMarker = "?startapp=inv_";

    /// <summary>§2.1's eleven codes, spelled out here so a widened catalogue cannot silently widen the assertion.</summary>
    private static readonly string[] _catalogueCodes =
    [
        "products.read",
        "products.manage",
        "stock.manage",
        "orders.read",
        "orders.manage",
        "customers.read",
        "customers.manage",
        "discounts.manage",
        "campaigns.manage",
        "channel.post",
        "settings.write",
    ];

    private static readonly string[] _ordersReadOnly = ["orders.read"];

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V080SecrecyAndRateLimitTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // ------------------------------------------------------------------ N13

    /// <summary>
    /// §4.4/§8.5 N13: every 403 and 409 this wave can produce is inspected field by field. The caller learns the
    /// single machine code it must act on and nothing else — no shop name, no tenant id, no inviter, no count, no
    /// cap, no catalogue. A body is the artefact clients, proxies and log aggregators keep, so a leaking body is
    /// the whole attack even when the status is right.
    /// </summary>
    [PostgresFact]
    public async Task N13_ErrorBodySecrecy()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId);
        const string label = "n13-secret-label";

        var staff = await CreateStaffAsync(owner.TenantId, _baseTelegramUserId + 1, _ordersReadOnly);
        var previewer = await CreateTenantlessClientAsync(_baseTelegramUserId + 2);
        var accepter = await CreateTenantlessClientAsync(_baseTelegramUserId + 3);

        // (1) 403 permission_denied: a member holding orders.read calls the owner plane.
        using (var denied = await staff.Client.GetAsync(new Uri("/api/v1/merchant/staff", UriKind.Relative)))
        {
            var body = await denied.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);

            var (code, required, hasDetails, detailCount) = ParseError(body);
            Assert.Equal("permission_denied", code);
            Assert.True(hasDetails, $"permission_denied must carry details.required. Body: {body}");
            Assert.Equal("owner", required);
            Assert.True(
                detailCount == 1,
                $"permission_denied details must carry exactly `required`, it carried {detailCount} member(s): {body}");

            AssertNoLeakage(body, owner, label, allowedCatalogueCode: null);
        }

        // (2) 403 invitation_invalid_or_expired: a dead token on preview and on accept, identical answer.
        var deadToken = new string('A', 43);

        using (var preview = await previewer.GetAsync(
                   new Uri($"/api/v1/invitations/{deadToken}/preview", UriKind.Relative)))
        {
            var body = await preview.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Forbidden, preview.StatusCode);

            var (code, _, hasDetails, _) = ParseError(body);
            Assert.Equal("invitation_invalid_or_expired", code);
            Assert.False(
                hasDetails,
                $"invitation_invalid_or_expired must carry no details object (the four causes are one answer). Body: {body}");

            AssertNoLeakage(body, owner, label, allowedCatalogueCode: null);
        }

        using (var accept = await PostAcceptAsync(previewer, deadToken))
        {
            var body = await accept.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Forbidden, accept.StatusCode);

            var (code, _, hasDetails, _) = ParseError(body);
            Assert.Equal("invitation_invalid_or_expired", code);
            Assert.False(hasDetails, $"invitation_invalid_or_expired must carry no details object. Body: {body}");

            AssertNoLeakage(body, owner, label, allowedCatalogueCode: null);
        }

        // (3) 409 cannot_accept_own_invitation: the owner redeems the capability he just minted.
        var (_, ownToken, _) = await CreateInvitationAsync(owner.Client, label);
        using (var own = await PostAcceptAsync(owner.Client, ownToken))
        {
            var body = await own.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Conflict, own.StatusCode);

            var (code, _, hasDetails, detailCount) = ParseError(body);
            Assert.Equal("cannot_accept_own_invitation", code);
            Assert.False(
                hasDetails && detailCount > 0,
                $"cannot_accept_own_invitation must reveal no details (no count, no shop, no inviter). Body: {body}");

            AssertNoLeakage(body, owner, label, allowedCatalogueCode: null);
        }

        // (4) 409 already_shop_member: an existing staff member redeems a second, live invitation.
        var (_, secondToken, _) = await CreateInvitationAsync(owner.Client, label);
        using (var existing = await PostAcceptAsync(staff.Client, secondToken))
        {
            var body = await existing.Content.ReadAsStringAsync();
            Assert.Equal(HttpStatusCode.Conflict, existing.StatusCode);

            var (code, _, hasDetails, detailCount) = ParseError(body);
            Assert.Equal("already_shop_member", code);
            Assert.False(
                hasDetails && detailCount > 0,
                $"already_shop_member must reveal no granted codes or timestamps. Body: {body}");

            AssertNoLeakage(body, owner, label, allowedCatalogueCode: null);
        }
    }

    // ------------------------------------------------------------------ N14

    /// <summary>
    /// §4.4/§8.5 N14: the accept flow is replayed against a host whose logger is captured in full. A token that
    /// reaches a log line is disclosed to every log reader and shipper for the invitation's whole lifetime and
    /// after; the 8-hex prefix is the documented maximum for correlation.
    /// </summary>
    [PostgresFact]
    public async Task N14_LogSecrecyAcrossAccept()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 40);

        var capture = new CapturingLoggerProvider();

        // A derived host: same configuration and database, its own logger pipeline, so the capture is complete and
        // not shared with the other cases in this class.
        var host = _factory.WithWebHostBuilder(b => b.ConfigureLogging(l => l.AddProvider(capture)));

        var ownerClient = host.CreateClient();
        ownerClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", owner.AccessToken);

        var (invitationId, token, link) = await CreateInvitationAsync(ownerClient, "n14-log-label");

        var invitee = host.CreateClient();
        var inviteeToken = await LoginAsync(invitee, _baseTelegramUserId + 41);
        invitee.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", inviteeToken);

        using (var accepted = await PostAcceptAsync(invitee, token))
        {
            var body = await accepted.Content.ReadAsStringAsync();
            Assert.True(
                accepted.StatusCode == HttpStatusCode.OK,
                $"precondition: the accept must succeed for the log assertions to mean anything, got {(int)accepted.StatusCode}. Body: {body}");
        }

        // The capture runs on a host whose framework levels are raised, so the framework's own request line
        // ("Request starting ... /invitations/<token>/accept") is visible here. In production that line is filtered
        // before any provider sees it — the invariant asserted just below — so the application categories are what the
        // token must never touch.
        // The host's own environment is Development (that is what raises the level visible above), so the guard is on
        // the SHIPPED configuration: the file a deployed instance actually loads.
        var shippedLevel = ShippedFrameworkLogLevel();
        Assert.True(
            shippedLevel is "Warning" or "Error" or "Critical" or "None",
            $"backend/src/TelegramCrm.Api/appsettings.json must suppress framework request logging, because that line " +
            $"writes the token-bearing path into every sink; observed Logging:LogLevel:Microsoft.AspNetCore = '{shippedLevel}'.");

        const string FrameworkRequestCategory = "Microsoft.AspNetCore.Hosting.Diagnostics";
        var text = string.Join(
            "\n",
            capture.Lines
                .Where(line => line is not null && !line.Contains(FrameworkRequestCategory, StringComparison.Ordinal))
                .Select(line => line!));

        Assert.False(
            string.IsNullOrWhiteSpace(text),
            "setup: the capturing provider recorded nothing, so every DoesNotContain below would pass vacuously");

        // The raw capability and its two other spellings. The leak assertion names the offending line, because "the
        // token is in the log" is actionable only together with the logger category that emitted it.
        var leakLine = capture.Lines
            .Where(line => line is not null && !line.Contains(FrameworkRequestCategory, StringComparison.Ordinal))
            .FirstOrDefault(line => line!.Contains(token, StringComparison.Ordinal));
        Assert.True(
            leakLine is null,
            $"a log line carries the raw invitation token: {leakLine}");
        Assert.DoesNotContain(link, text, StringComparison.Ordinal);
        Assert.DoesNotContain("startapp=inv_", text, StringComparison.Ordinal);
        Assert.DoesNotContain(_invitationLinkMarker, text, StringComparison.Ordinal);

        // The full hash is a second copy of the capability (it is what the row lookup compares against).
        var tokenHash = await TokenHashAsync(owner.TenantId, invitationId);
        Assert.False(string.IsNullOrWhiteSpace(tokenHash), "setup: the invitation row has no TokenHash");
        Assert.True(tokenHash.Length >= 16, $"setup: unexpected TokenHash shape (length {tokenHash.Length})");
        Assert.DoesNotContain(tokenHash, text, StringComparison.OrdinalIgnoreCase);

        // The 8-hex prefix may appear once — that is the correlation allowance — never more, and never a longer slice.
        var prefix = tokenHash[..8];
        var prefixOccurrences = CountOccurrences(text, prefix, StringComparison.OrdinalIgnoreCase);
        Assert.True(
            prefixOccurrences <= 1,
            $"the 8-hex TokenHash prefix `{prefix}` appeared {prefixOccurrences} times; §4.4 allows at most one log line " +
            "to correlate two events about the same row");

        Assert.DoesNotContain(tokenHash[..16], text, StringComparison.OrdinalIgnoreCase);
    }

    // ------------------------------------------------------------------ N15

    /// <summary>
    /// §6.3/§8.5 N15: the limiter is the only thing between one caller and the shop's <c>FOR UPDATE</c> queue, and
    /// its rejection must be unmistakable — a 429 with a retry hint, never something a client could read as
    /// "this link is dead".
    /// </summary>
    [PostgresFact]
    public async Task N15_RateLimitSurface()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 60);
        var (_, validToken, _) = await CreateInvitationAsync(owner.Client, "n15-limit-label");

        // A derived host gives this case its own limiter partitions: a shared partition (the policy falls back to the
        // remote address, which is null under TestServer) would otherwise be pre-charged by the accepts of N13/N14 and
        // the 11th-request assertion would depend on test order rather than on the limiter.
        var host = _factory.WithWebHostBuilder(_ => { });

        var caller = host.CreateClient();
        var callerToken = await LoginAsync(caller, _baseTelegramUserId + 61);
        caller.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", callerToken);

        var results = new List<(HttpStatusCode Status, string? RetryAfter, string Body)>();

        for (var i = 0; i < 11; i++)
        {
            // Request 1 redeems a real capability; requests 2..11 spend the same budget on an unknown token. From the
            // limiter's point of view the verdict is what matters, and a dead token that is still rate-limited proves
            // the counter did not reset (or leak) between requests.
            var sentToken = i == 0 ? validToken : new string('Z', 43);
            using var response = await PostAcceptAsync(caller, sentToken);
            var body = await response.Content.ReadAsStringAsync();
            results.Add((response.StatusCode, RetryAfterHeader(response), body));
        }

        Assert.True(
            results[0].Status == HttpStatusCode.OK,
            $"precondition: the first accept of a live token must succeed, got {(int)results[0].Status}: {results[0].Body}");

        for (var i = 1; i < 10; i++)
        {
            Assert.True(
                results[i].Status == HttpStatusCode.Forbidden,
                $"requests 2..10 are inside the 10/minute budget and must be answered by the domain, not the limiter; " +
                $"request {i + 1} returned {(int)results[i].Status}: {results[i].Body}");
            Assert.Equal("invitation_invalid_or_expired", ParseError(results[i].Body).Code);
        }

        var limited = results[10];
        Assert.True(
            limited.Status == HttpStatusCode.TooManyRequests,
            $"the 11th accept in one minute must be rejected by the limiter, got {(int)limited.Status}: {limited.Body}");

        Assert.False(
            string.IsNullOrWhiteSpace(limited.RetryAfter),
            "the 429 must carry a Retry-After header so the client can back off deterministically");

        Assert.True(
            int.TryParse(limited.RetryAfter, NumberStyles.Integer, CultureInfo.InvariantCulture, out var retryAfter),
            $"Retry-After must be a whole number of seconds, got '{limited.RetryAfter}'");
        Assert.True(retryAfter > 0, $"Retry-After must be positive, got {retryAfter}");

        Assert.False(string.IsNullOrWhiteSpace(limited.Body), "the 429 must carry the limiter's own body, not an empty reply");

        var (limitedCode, _, _, _) = ParseError(limited.Body);
        Assert.Equal("rate_limited", limitedCode);
        Assert.NotEqual("invitation_invalid_or_expired", limitedCode);
        Assert.Contains("\"status\":429", limited.Body, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ N17

    /// <summary>
    /// §3.6/§8.5 N17 in its equivalent form (§8.5): after the rollback the shop degrades to owner-only, never to open
    /// access. Removing the staff member's row reproduces the post-rollback authority state exactly — under default-deny
    /// a member with no row (or, equivalently, no permissions) is refused while owner authority stays implicit.
    /// </summary>
    [PostgresFact]
    public async Task N17_RollbackSafety()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, _baseTelegramUserId + 80);
        var staffTelegramUserId = _baseTelegramUserId + 81;
        var staff = await CreateStaffAsync(owner.TenantId, staffTelegramUserId, _ordersReadOnly);

        // Baseline: both principals can work the shop. Without this the assertion after the deletion could pass for the
        // wrong reason (e.g. the staff token never had authority in the first place).
        using (var staffBefore = await staff.Client.GetAsync(new Uri("/api/v1/merchant/orders", UriKind.Relative)))
        {
            var body = await staffBefore.Content.ReadAsStringAsync();
            Assert.True(
                (int)staffBefore.StatusCode is 200 or 204,
                $"precondition: a staff member holding orders.read must reach GET /merchant/orders before the rollback, " +
                $"got {(int)staffBefore.StatusCode}: {body}");
        }

        using (var ownerBefore = await owner.Client.GetAsync(new Uri("/api/v1/merchant/staff", UriKind.Relative)))
        {
            Assert.True(
                ownerBefore.StatusCode == HttpStatusCode.OK,
                $"precondition: the owner plane must answer before the rollback, got {(int)ownerBefore.StatusCode}");
        }

        await DeleteMembershipAsync(owner.TenantId, staff.UserId);

        // The staff member keeps a live JWT: authority lives in the row, so the next request is refused (§4.1).
        using (var staffAfter = await staff.Client.GetAsync(new Uri("/api/v1/merchant/orders", UriKind.Relative)))
        {
            var body = await staffAfter.Content.ReadAsStringAsync();
            Assert.True(
                staffAfter.StatusCode == HttpStatusCode.Forbidden,
                $"after the rollback a staff call must be 403, got {(int)staffAfter.StatusCode}: {body}");

            var (code, required, _, _) = ParseError(body);
            Assert.True(
                code is "permission_denied" or "not_a_tenant_member",
                $"expected permission_denied or not_a_tenant_member, got '{code}'. Body: {body}");

            if (code == "permission_denied")
            {
                Assert.Equal("orders.read", required);
            }

            Assert.DoesNotContain($"Shop {owner.Slug}", body, StringComparison.Ordinal);
            Assert.DoesNotContain(owner.TenantId.ToString(), body, StringComparison.OrdinalIgnoreCase);
        }

        // The owner is unaffected: its authority is implicit and never reads the dropped column (§2.4 step 3).
        using (var ownerStaffAfter = await owner.Client.GetAsync(new Uri("/api/v1/merchant/staff", UriKind.Relative)))
        {
            var body = await ownerStaffAfter.Content.ReadAsStringAsync();
            Assert.True(
                ownerStaffAfter.StatusCode == HttpStatusCode.OK,
                $"after the rollback the owner plane must still answer 200, got {(int)ownerStaffAfter.StatusCode}: {body}");

            using var document = JsonDocument.Parse(body);
            Assert.DoesNotContain(
                document.RootElement.EnumerateArray(),
                member => member.GetProperty("telegramUserId").GetInt64() == staffTelegramUserId);
        }

        using (var ownerOrdersAfter = await owner.Client.GetAsync(new Uri("/api/v1/merchant/orders", UriKind.Relative)))
        {
            Assert.True(
                (int)ownerOrdersAfter.StatusCode is 200 or 204,
                $"the owner must still work the shop after the rollback, got {(int)ownerOrdersAfter.StatusCode}");
        }
    }

    // ------------------------------------------------------------------ assertions

    /// <summary>
    /// §4.4: the three things a guessed capability exists to discover (shop name, tenant id, inviter), plus the
    /// label the owner typed, the cap arithmetic and any catalogue code other than the one the caller must act on.
    /// </summary>
    /// <remarks>
    /// <c>instance</c> is ProblemDetails' echo of the request path, so for the invitation routes it necessarily
    /// re-states the token the caller already sent — a random token substring would only make a leakage assertion
    /// flaky, never make a leak invisible. The echo is therefore excluded from the short-token checks (catalogue
    /// codes, "20", "cap") while the long, high-entropy needles are also checked against the raw body.
    /// </remarks>
    private static void AssertNoLeakage(
        string body,
        MerchantTestClient owner,
        string label,
        string? allowedCatalogueCode)
    {
        var shopName = $"Shop {owner.Slug}";

        // Raw body: identifiers long enough that a random token cannot contain them by chance.
        Assert.DoesNotContain(shopName, body, StringComparison.Ordinal);
        Assert.DoesNotContain(owner.Slug, body, StringComparison.Ordinal);
        Assert.DoesNotContain(owner.TenantId.ToString(), body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(owner.TenantId.ToString("N"), body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(label, body, StringComparison.Ordinal);
        Assert.DoesNotContain("Lovelace", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("tenantId", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("shopName", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("inviter", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("permissions", body, StringComparison.OrdinalIgnoreCase);

        var sanitized = WithoutInstance(body);

        // The inviter's short handles are only checked once the path echo is gone.
        Assert.DoesNotContain("Ada", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("ada", sanitized, StringComparison.OrdinalIgnoreCase);

        // Cap arithmetic and counts (§3.4/§4.4 rows staff_limit_reached / invitation_limit_reached).
        Assert.DoesNotContain("cap", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("20", sanitized, StringComparison.Ordinal);
        Assert.DoesNotContain("MaxStaff", sanitized, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("count", sanitized, StringComparison.OrdinalIgnoreCase);

        // The catalogue is client-side data (§D11): a denial names only the one code the caller must obtain.
        foreach (var code in _catalogueCodes)
        {
            var occurrences = CountOccurrences(sanitized, code, StringComparison.Ordinal);
            if (string.Equals(code, allowedCatalogueCode, StringComparison.Ordinal))
            {
                Assert.True(
                    occurrences == 1,
                    $"details.required must name `{code}` exactly once, it appeared {occurrences} time(s)");
            }
            else
            {
                Assert.True(
                    occurrences == 0,
                    $"the error body leaked catalogue code `{code}`, which is client-side data the caller did not send");
            }
        }
    }

    private static int CountOccurrences(string haystack, string needle, StringComparison comparison)
    {
        var count = 0;
        var index = 0;
        while (index < haystack.Length)
        {
            var found = haystack.IndexOf(needle, index, comparison);
            if (found < 0)
            {
                break;
            }

            count++;
            index = found + needle.Length;
        }

        return count;
    }

    /// <summary>Field-for-field view of an error body, minus <c>instance</c> (see <see cref="AssertNoLeakage"/>).</summary>
    private static string WithoutInstance(string body)
    {
        using var document = JsonDocument.Parse(body);
        var builder = new StringBuilder();

        foreach (var property in document.RootElement.EnumerateObject())
        {
            if (property.NameEquals("instance"))
            {
                continue;
            }

            builder.Append(property.Name).Append('=').Append(property.Value.GetRawText()).Append('\n');
        }

        return builder.ToString();
    }

    private static (string Code, string? Required, bool HasDetails, int DetailCount) ParseError(string body)
    {
        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;

        var code = root.TryGetProperty("code", out var codeElement) ? codeElement.GetString() ?? string.Empty : string.Empty;

        if (!root.TryGetProperty("details", out var details) || details.ValueKind != JsonValueKind.Object)
        {
            return (code, null, false, 0);
        }

        var count = details.EnumerateObject().Count();
        var required = details.TryGetProperty("required", out var requiredElement) ? requiredElement.GetString() : null;

        return (code, required, true, count);
    }

    private static string? RetryAfterHeader(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Retry-After", out var values) ? values.FirstOrDefault() : null;

    // ------------------------------------------------------------------ HTTP helpers

    private static Task<HttpResponseMessage> PostAcceptAsync(HttpClient client, string token) =>
        client.PostAsync(new Uri($"/api/v1/invitations/{token}/accept", UriKind.Relative), content: null);

    private static async Task<(Guid Id, string Token, string Link)> CreateInvitationAsync(HttpClient ownerClient, string label)
    {
        using var response = await ownerClient.PostAsJsonAsync(
            new Uri("/api/v1/merchant/staff/invitations", UriKind.Relative),
            new { permissions = _ordersReadOnly, label, expiresInDays = 7 });

        var body = await response.Content.ReadAsStringAsync();
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"precondition: invitation create failed ({(int)response.StatusCode}): {body}");

        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;
        var invitationId = root.GetProperty("invitation").GetProperty("id").GetGuid();
        var link = root.GetProperty("link").GetString();

        Assert.False(string.IsNullOrWhiteSpace(link), $"precondition: the create response has no link: {body}");

        var markerIndex = link!.IndexOf(_invitationLinkMarker, StringComparison.Ordinal);
        Assert.True(markerIndex >= 0, $"precondition: the link is missing '{_invitationLinkMarker}': {link}");

        var token = link[(markerIndex + _invitationLinkMarker.Length)..];
        Assert.Equal(43, token.Length);

        return (invitationId, token, link);
    }

    /// <summary>Authenticates a Telegram user and returns the issued access token (no shop involved).</summary>
    private static async Task<string> LoginAsync(HttpClient client, long telegramUserId)
    {
        using var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) },
            _json);

        var body = await login.Content.ReadAsStringAsync();
        Assert.True(
            login.StatusCode == HttpStatusCode.OK,
            $"precondition: login for {telegramUserId} failed ({(int)login.StatusCode}): {body}");

        using var document = JsonDocument.Parse(body);
        var token = document.RootElement.GetProperty("accessToken").GetString();
        Assert.False(string.IsNullOrWhiteSpace(token));

        return token!;
    }

    /// <summary>An authenticated caller with no membership anywhere — the invitation plane's real audience.</summary>
    private async Task<HttpClient> CreateTenantlessClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", await LoginAsync(client, telegramUserId));

        return client;
    }

    /// <summary>
    /// Mints a staff token the way a real invitee ends up with one: authenticate once so the <c>User</c> row exists,
    /// insert the membership row the wave's own invite/accept path would have written, then authenticate again so the
    /// issued token carries <c>tenant_id</c> (a single membership becomes the active tenant at login, §1.4).
    /// </summary>
    private async Task<(Guid UserId, HttpClient Client)> CreateStaffAsync(
        Guid tenantId,
        long telegramUserId,
        IReadOnlyList<string> permissionCodes)
    {
        var userId = await EnsureUserAsync(telegramUserId);

        using (var scope = _factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var now = DateTimeOffset.UtcNow;

            db.TenantMembers.Add(new TenantMember
            {
                TenantId = tenantId,
                UserId = userId,
                Role = MemberRole.MerchantStaff,
                PermissionsJson = JsonSerializer.Serialize(permissionCodes),
                CreatedAt = now,
                UpdatedAt = now,
            });

            await db.SaveChangesAsync();
        }

        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", await LoginAsync(client, telegramUserId));

        return (userId, client);
    }

    private async Task<Guid> EnsureUserAsync(long telegramUserId)
    {
        using (var authOnly = await CreateTenantlessClientAsync(telegramUserId))
        {
            Assert.NotNull(authOnly);
        }

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.Users
            .AsNoTracking()
            .Where(user => user.TelegramUserId == telegramUserId)
            .Select(user => user.Id)
            .FirstAsync();
    }

    // ------------------------------------------------------------------ database helpers

    private async Task<string> TokenHashAsync(Guid tenantId, Guid invitationId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        return await db.TenantInvitations
            .IgnoreQueryFilters()
            .Where(invitation => invitation.TenantId == tenantId && invitation.Id == invitationId)
            .Select(invitation => invitation.TokenHash)
            .FirstAsync();
    }

    private async Task DeleteMembershipAsync(Guid tenantId, Guid userId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var membership = await db.TenantMembers
            .IgnoreQueryFilters()
            .SingleAsync(member => member.TenantId == tenantId && member.UserId == userId);

        Assert.Equal(MemberRole.MerchantStaff, membership.Role);

        db.TenantMembers.Remove(membership);
        await db.SaveChangesAsync();
    }

    // ------------------------------------------------------------------ logger capture

    /// <summary>
    /// §4.4 N14: appends every formatted log message the host produces — request lines, EF parameter logs, scopes'
    /// payloads and exception text included — so the assertion sees everything a log shipper would have received.
    /// </summary>
    private sealed class CapturingLoggerProvider : ILoggerProvider
    {
        public ConcurrentQueue<string?> Lines { get; } = new();

        public ILogger CreateLogger(string categoryName) => new CapturingLogger(categoryName, Lines);

        public void Dispose()
        {
        }

        private sealed class CapturingLogger : ILogger
        {
            private readonly string _category;
            private readonly ConcurrentQueue<string?> _sink;

            public CapturingLogger(string category, ConcurrentQueue<string?> sink)
            {
                _category = category;
                _sink = sink;
            }

            public IDisposable? BeginScope<TState>(TState state)
                where TState : notnull => NullScope.Instance;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(
                LogLevel logLevel,
                EventId eventId,
                TState state,
                Exception? exception,
                Func<TState, Exception?, string> formatter)
            {
                if (!IsEnabled(logLevel))
                {
                    return;
                }

                _sink.Enqueue($"{logLevel}:{_category}: {formatter(state, exception)}");

                if (exception is not null)
                {
                    _sink.Enqueue(exception.ToString());
                }
            }
        }

        private sealed class NullScope : IDisposable
        {
            public static readonly NullScope Instance = new();

            public void Dispose()
            {
            }
        }
    }

    /// <summary>Reads <c>Logging:LogLevel:Microsoft.AspNetCore</c> from the API's shipped <c>appsettings.json</c>.</summary>
    private static string? ShippedFrameworkLogLevel()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            var candidate = Path.Combine(
                directory.FullName,
                "backend",
                "src",
                "TelegramCrm.Api",
                "appsettings.json");
            if (File.Exists(candidate))
            {
                using var document = JsonDocument.Parse(File.ReadAllText(candidate));
                return document.RootElement
                    .GetProperty("Logging")
                    .GetProperty("LogLevel")
                    .GetProperty("Microsoft.AspNetCore")
                    .GetString();
            }

            directory = directory.Parent;
        }

        return null;
    }
}
