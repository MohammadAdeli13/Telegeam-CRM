using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.8.0-contract §8.5 — the mandatory negative security gate for PR-1 (RBAC backend).
/// Every test here attacks the running host with a real HTTP request and asserts the deterministic §4.1/§4.4 answer;
/// none of them asserts a feature. The authority under attack is the per-request <c>TenantMembers</c> row, never the
/// <c>role</c> or <c>permissions</c> claim, so each test re-mints an unchanged token and proves the row still rules.
/// </summary>
public sealed class V080AuthorizationNegativeTests : IClassFixture<CrmApiFactory>
{
    private static readonly string[] _ordersReadPermissions = ["orders.read"];

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// The eleven catalogue codes of §2.1, spelled out here on purpose: granting "every code that exists" must not be
    /// derived from production code, or an accidentally widened catalogue would widen this test with it.
    /// </summary>
    private static readonly string[] _allCatalogueCodes =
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

    /// <summary>43 base64url characters = 32 bytes = D7's token shape, and no such invitation exists.</summary>
    private static readonly string _deadInvitationToken = new('A', 43);

    // One-code grants, shared so the grant list is a named value rather than an inline array at each call site.
    private static readonly string[] _ordersReadOnly = ["orders.read"];
    private static readonly string[] _ordersManageOnly = ["orders.manage"];
    private static readonly string[] _productsReadOnly = ["products.read"];
    private static readonly string[] _productsManageOnly = ["products.manage"];
    private static readonly string[] _settingsWriteOnly = ["settings.write"];

    private const string _merchantRoot = "/api/v1/merchant";

    private readonly CrmApiFactory _factory;

    public V080AuthorizationNegativeTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    /// <summary>
    /// N1 — §8.5/§2.3: the peer with the most codes still cannot reach the six routes that decide who else gets in.
    /// Staff token holds the whole catalogue; every owner-plane route must answer the owner-only denial before the
    /// endpoint delegate runs, and no row may move.
    /// </summary>
    [PostgresFact]
    public async Task N1_StaffCannotReachOwnerPlane()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910100, slug: "n1-owner");
        var staff = await CreateStaffAsync(owner.TenantId, 910101, _allCatalogueCodes);

        var membersBefore = await CountMembersAsync(owner.TenantId);
        var invitationsBefore = await CountInvitationsAsync(owner.TenantId);

        var unassignedUserId = Guid.NewGuid();
        var unassignedInvitationId = Guid.NewGuid();
        var wellFormedPermissions = new { permissions = new[] { "orders.read" } };

        var attempts = new (string Label, HttpRequestMessage Request)[]
        {
            ("GET staff", NewRequest(HttpMethod.Get, $"{_merchantRoot}/staff")),
            ("GET invitations", NewRequest(HttpMethod.Get, $"{_merchantRoot}/staff/invitations")),
            ("POST invitations", NewRequest(HttpMethod.Post, $"{_merchantRoot}/staff/invitations", wellFormedPermissions)),
            ("DELETE invitation", NewRequest(HttpMethod.Delete, $"{_merchantRoot}/staff/invitations/{unassignedInvitationId}")),
            ("PATCH member", NewRequest(HttpMethod.Patch, $"{_merchantRoot}/staff/{unassignedUserId}", wellFormedPermissions)),
            ("DELETE member", NewRequest(HttpMethod.Delete, $"{_merchantRoot}/staff/{unassignedUserId}")),
        };

        foreach (var (label, request) in attempts)
        {
            using (request)
            {
                var response = await staff.Client.SendAsync(request);
                var payload = await response.Content.ReadAsStringAsync();

                Assert.True(
                    response.StatusCode == HttpStatusCode.Forbidden,
                    $"{label}: expected 403 for a staff member on the owner plane, got {(int)response.StatusCode}. Body: {payload}");

                using var document = JsonDocument.Parse(payload);
                var root = document.RootElement;

                Assert.True(
                    root.GetProperty("code").GetString() == "permission_denied",
                    $"{label}: expected code permission_denied, got {root.GetProperty("code").GetString()}. Body: {payload}");

                var required = root.GetProperty("details").GetProperty("required").GetString();
                Assert.True(required == "owner", $"{label}: expected details.required = owner, got {required}. Body: {payload}");
            }
        }

        Assert.Equal(membersBefore, await CountMembersAsync(owner.TenantId));
        Assert.Equal(invitationsBefore, await CountInvitationsAsync(owner.TenantId));
        Assert.Equal(0, await CountInvitationsAsync(owner.TenantId));
    }

    /// <summary>
    /// N2 — §8.5/§2.4: there is no authority hierarchy, so no code implies another. The read-only order member is
    /// denied the status write (and denied before any 404 could confirm the order exists), and the order manager is
    /// denied the product create.
    /// </summary>
    [PostgresFact]
    public async Task N2_NoImplicitCrossCode()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910110, slug: "n2-owner");
        var orderReader = await CreateStaffAsync(owner.TenantId, 910111, _ordersReadOnly);
        var orderManager = await CreateStaffAsync(owner.TenantId, 910112, _ordersManageOnly);

        // A random order id on purpose: the policy must answer before the handler, so 403 proves precedence over the
        // 404 the endpoint would otherwise return for an unknown id.
        using var statusRequest = NewRequest(
            HttpMethod.Patch,
            $"{_merchantRoot}/orders/{Guid.NewGuid()}/status",
            new { status = "Paid", reason = "n2" });

        var statusResponse = await orderReader.Client.SendAsync(statusRequest);
        await AssertPermissionDeniedAsync(statusResponse, "orders.manage", "PATCH orders/{id}/status by orders.read member");

        using var productRequest = NewRequest(HttpMethod.Post, $"{_merchantRoot}/products", new
        {
            categoryId = Guid.NewGuid(),
            name = "N2 product",
            price = 1000m,
            stock = 1,
            isActive = true,
        });

        var productResponse = await orderManager.Client.SendAsync(productRequest);
        await AssertPermissionDeniedAsync(productResponse, "products.manage", "POST products by orders.manage member");
    }

    /// <summary>
    /// N3 — §8.5/§4.1: a token is not a grant. The row delete is the revocation, and the very next request that the
    /// same token made successfully a moment earlier must be answered with not_a_tenant_member.
    /// </summary>
    [PostgresFact]
    public async Task N3_RevokedMemberReusesLiveJwt()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910120, slug: "n3-owner");
        var staff = await CreateStaffAsync(owner.TenantId, 910121, _productsReadOnly);

        using (var before = NewRequest(HttpMethod.Get, $"{_merchantRoot}/products"))
        {
            var allowed = await staff.Client.SendAsync(before);
            var allowedPayload = await allowed.Content.ReadAsStringAsync();

            Assert.True(
                allowed.StatusCode == HttpStatusCode.OK,
                $"precondition: the staff token must work before revocation, got {(int)allowed.StatusCode}. Body: {allowedPayload}");
        }

        int removed;
        using (var scope = _factory.Services.CreateScope())
        {
            var setter = scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>();
            setter.SetSystemTenant(owner.TenantId);

            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            removed = await db.TenantMembers
                .Where(member => member.TenantId == owner.TenantId && member.UserId == staff.UserId)
                .ExecuteDeleteAsync();
        }

        Assert.Equal(1, removed);

        using var afterRequest = NewRequest(HttpMethod.Get, $"{_merchantRoot}/products");
        var afterResponse = await staff.Client.SendAsync(afterRequest);
        var afterPayload = await afterResponse.Content.ReadAsStringAsync();

        Assert.True(
            afterResponse.StatusCode == HttpStatusCode.Forbidden,
            $"expected 403 for a revoked member reusing a live JWT, got {(int)afterResponse.StatusCode}. Body: {afterPayload}");

        using var document = JsonDocument.Parse(afterPayload);
        var code = document.RootElement.GetProperty("code").GetString();

        Assert.True(code == "not_a_tenant_member", $"expected code not_a_tenant_member, got {code}. Body: {afterPayload}");
    }

    /// <summary>
    /// N4 — §8.5/§4.1: narrowing is read per request, so it is a real revocation rather than a UI gesture. The owner
    /// replaces the grant through the real endpoint; the member's unchanged token is denied on the next call.
    /// </summary>
    [PostgresFact]
    public async Task N4_NarrowedMemberReusesSameToken()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910130, slug: "n4-owner");
        var staff = await CreateStaffAsync(owner.TenantId, 910131, _productsManageOnly);
        var tokenBeforeNarrowing = staff.Token;

        using (var patchRequest = NewRequest(
            HttpMethod.Patch,
            $"{_merchantRoot}/staff/{staff.UserId}",
            new { permissions = _ordersReadPermissions }))
        {
            var narrowed = await owner.Client.SendAsync(patchRequest);
            var narrowedPayload = await narrowed.Content.ReadAsStringAsync();

            Assert.True(
                narrowed.StatusCode == HttpStatusCode.OK,
                $"precondition: the owner must be able to narrow a member, got {(int)narrowed.StatusCode}. Body: {narrowedPayload}");
        }

        // The token is byte-identical: proof that the decision comes from the row, not from anything in the JWT.
        Assert.Equal(tokenBeforeNarrowing, staff.Token);

        using var productRequest = NewRequest(HttpMethod.Post, $"{_merchantRoot}/products", new
        {
            categoryId = Guid.NewGuid(),
            name = "N4 product",
            price = 1000m,
            stock = 1,
            isActive = true,
        });

        var productResponse = await staff.Client.SendAsync(productRequest);
        await AssertPermissionDeniedAsync(
            productResponse,
            "products.manage",
            "POST products by a member narrowed to orders.read");
    }

    /// <summary>
    /// N5 — §8.5/§4.1: (a) the signature is the only thing that makes a claim meaningful, so a hand-edited token is a
    /// 401 challenge and never a 403; (b) a perfectly signed token whose subject has no membership row buys nothing.
    /// </summary>
    [PostgresFact]
    public async Task N5_ClaimForgeryAndForeignSubject()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910140, slug: "n5-owner");

        var forged = FlipSignatureCharacter(owner.AccessToken);
        Assert.NotEqual(owner.AccessToken, forged);

        var forgedClient = _factory.CreateClient();
        forgedClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", forged);

        using (var forgedRequest = NewRequest(HttpMethod.Get, $"{_merchantRoot}/products"))
        {
            var forgedResponse = await forgedClient.SendAsync(forgedRequest);
            var forgedPayload = await forgedResponse.Content.ReadAsStringAsync();

            Assert.True(
                forgedResponse.StatusCode == HttpStatusCode.Unauthorized,
                $"a tampered signature must be 401, never 403; got {(int)forgedResponse.StatusCode}. Body: {forgedPayload}");
            Assert.NotEqual(HttpStatusCode.Forbidden, forgedResponse.StatusCode);
        }

        // A third identity: authenticated, correctly signed, but not a member of the owner's shop.
        var foreign = await RegisterTelegramUserAsync(910141);
        var foreignClient = _factory.CreateClient();
        foreignClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", foreign.AccessToken);

        using var foreignRequest = NewRequest(HttpMethod.Get, $"{_merchantRoot}/products");
        var foreignResponse = await foreignClient.SendAsync(foreignRequest);
        var foreignPayload = await foreignResponse.Content.ReadAsStringAsync();

        Assert.True(
            foreignResponse.StatusCode == HttpStatusCode.Forbidden,
            $"a valid token without a membership row must be 403, got {(int)foreignResponse.StatusCode}. Body: {foreignPayload}");

        using var document = JsonDocument.Parse(foreignPayload);
        var code = document.RootElement.GetProperty("code").GetString();

        Assert.True(code == "not_a_tenant_member", $"expected code not_a_tenant_member, got {code}. Body: {foreignPayload}");
    }

    /// <summary>
    /// N6 — §8.5: the 404-versus-403 choice is the difference between "no such person" and "such a person, elsewhere".
    /// A's owner sees exactly A's rows, and addressing B's staff by id answers 404 rather than a confirming denial.
    /// </summary>
    [PostgresFact]
    public async Task N6_CrossTenantEnumeration()
    {
        var shopA = await MerchantTestClient.CreateAsync(_factory, 910150, slug: "n6-shop-a");
        var staffA = await CreateStaffAsync(shopA.TenantId, 910151, _ordersReadOnly);

        var shopB = await MerchantTestClient.CreateAsync(_factory, 910160, slug: "n6-shop-b");
        var staffB = await CreateStaffAsync(shopB.TenantId, 910161, _ordersReadOnly);

        using (var listRequest = NewRequest(HttpMethod.Get, $"{_merchantRoot}/staff"))
        {
            var listResponse = await shopA.Client.SendAsync(listRequest);
            var listPayload = await listResponse.Content.ReadAsStringAsync();

            Assert.True(
                listResponse.StatusCode == HttpStatusCode.OK,
                $"precondition: the owner must be able to list staff, got {(int)listResponse.StatusCode}. Body: {listPayload}");

            using var document = JsonDocument.Parse(listPayload);
            var rows = document.RootElement.EnumerateArray().ToArray();

            Assert.Equal(2, rows.Length);

            var subjects = rows
                .Select(row => row.GetProperty("userId").GetString())
                .ToArray();
            var telegramIds = rows
                .Select(row => row.GetProperty("telegramUserId").GetInt64())
                .ToArray();

            Assert.Contains(staffA.UserId.ToString(), subjects);
            Assert.DoesNotContain(staffB.UserId.ToString(), subjects);
            Assert.DoesNotContain(910160L, telegramIds);
            Assert.DoesNotContain(910161L, telegramIds);
        }

        using var crossRequest = NewRequest(
            HttpMethod.Patch,
            $"{_merchantRoot}/staff/{staffB.UserId}",
            new { permissions = _ordersReadPermissions });

        var crossResponse = await shopA.Client.SendAsync(crossRequest);
        var crossPayload = await crossResponse.Content.ReadAsStringAsync();

        Assert.True(
            crossResponse.StatusCode == HttpStatusCode.NotFound,
            $"a member of another tenant must answer 404, never a confirming 403; got {(int)crossResponse.StatusCode}. Body: {crossPayload}");

        // B's membership must be untouched by A's attempt.
        Assert.Equal(2, await CountMembersAsync(shopB.TenantId));
    }

    /// <summary>
    /// N16 — §8.5/§2.4 step 5: the guard against the future. The host must start (the startup assertion is part of the
    /// boot path), every <c>/api/v1/merchant…</c> route must carry a <c>PermissionRequirement</c>-backed policy, and
    /// the six owner-plane routes must be present in the table the assertion inspected.
    /// </summary>
    [PostgresFact]
    public async Task N16_MetadataRegression()
    {
        // Building the host runs MerchantPermissionMetadataAssertion, so an unprotected merchant route fails here.
        using var client = _factory.CreateClient();
        Assert.NotNull(client);

        var sources = _factory.Services.GetServices<EndpointDataSource>().ToArray();
        Assert.NotEmpty(sources);

        var knownPolicies = new HashSet<string>(StringComparer.Ordinal)
        {
            "owner-only",
            "merchant-member",
        };

        var routes = new HashSet<string>(StringComparer.Ordinal);
        var merchantRoutes = 0;
        var violations = new List<string>();

        foreach (var endpoint in sources.SelectMany(source => source.Endpoints).OfType<RouteEndpoint>())
        {
            var pattern = NormalizePattern(endpoint.RoutePattern.RawText);
            if (!IsMerchantRoute(pattern))
            {
                continue;
            }

            merchantRoutes++;

            var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? Array.Empty<string>();
            foreach (var method in methods)
            {
                routes.Add($"{method} {pattern}");
            }

            var policies = endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()
                .Select(data => data.Policy)
                .Where(policy => !string.IsNullOrEmpty(policy))
                .ToArray();

            var protectedByPermission = policies.Any(policy =>
                policy!.StartsWith("perm:", StringComparison.Ordinal) || knownPolicies.Contains(policy));

            if (!protectedByPermission)
            {
                violations.Add($"{string.Join(",", methods)} {pattern} [policies: {string.Join(",", policies)}]");
            }
        }

        Assert.True(
            violations.Count == 0,
            $"{violations.Count} merchant route(s) carry no permission policy: {string.Join(" | ", violations)}");

        // The vacuous-pass guard: the host maps the merchant surface unconditionally (105 operations before v0.8.0).
        Assert.True(merchantRoutes >= 105, $"expected at least 105 merchant routes, observed {merchantRoutes}");

        var ownerPlane = new[]
        {
            "GET /api/v1/merchant/staff",
            "GET /api/v1/merchant/staff/invitations",
            "POST /api/v1/merchant/staff/invitations",
            "DELETE /api/v1/merchant/staff/invitations/{invitationId:guid}",
            "PATCH /api/v1/merchant/staff/{userId:guid}",
            "DELETE /api/v1/merchant/staff/{userId:guid}",
        };

        foreach (var expected in ownerPlane)
        {
            Assert.True(
                routes.Contains(expected),
                $"the route table is missing the owner-plane route '{expected}'. Observed staff routes: " +
                string.Join(" | ", routes.Where(route => route.Contains("/staff", StringComparison.Ordinal))));
        }
    }

    /// <summary>
    /// N18 — §8.5/§2.3: the money-critical fields are owner-only even for a member holding <c>settings.write</c>, and
    /// the refusal must leave the shop row exactly as it was.
    /// </summary>
    [PostgresFact]
    public async Task N18_OwnerFieldsGuardedForStaff()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910180, slug: "n18-owner");
        var staff = await CreateStaffAsync(owner.TenantId, 910181, _settingsWriteOnly);

        using (var settingsRequest = NewRequest(HttpMethod.Put, $"{_merchantRoot}/settings", new
        {
            settings = new[]
            {
                new { key = "paymentCardNumber", value = "6037999911112222" },
                new { key = "cardNumber", value = "6037999911112222" },
            },
        }))
        {
            var settingsResponse = await staff.Client.SendAsync(settingsRequest);
            await AssertPermissionDeniedAsync(
                settingsResponse,
                "owner",
                "PUT settings with a payment card field by a settings.write member");
        }

        using (var shopRequest = NewRequest(
            HttpMethod.Patch,
            $"{_merchantRoot}/shop",
            new { name = "Hijacked shop", slug = "hijacked-slug", currency = "USD" }))
        {
            var shopResponse = await staff.Client.SendAsync(shopRequest);
            await AssertPermissionDeniedAsync(
                shopResponse,
                "owner",
                "PATCH shop name/slug/currency by a settings.write member");
        }

        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);

        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var tenant = await db.Tenants.AsNoTracking().FirstAsync(row => row.Id == owner.TenantId);
        Assert.Equal($"Shop {owner.Slug}", tenant.Name);
        Assert.Equal(owner.Slug, tenant.Slug);

        var settingKeys = await db.ShopSettings.Select(setting => setting.Key).ToListAsync();
        var cardSettingWritten = settingKeys.Any(key => key.Contains("card", StringComparison.OrdinalIgnoreCase));
        Assert.False(cardSettingWritten);
    }

    /// <summary>
    /// N19 — §8.5/§4.4: a dead token must not become an existence oracle. The caller is already a member of a shop,
    /// submits a token that matches nothing, and the answer must be the single safe code with no shop name and no
    /// tenant id anywhere in the body.
    /// </summary>
    [PostgresFact]
    public async Task N19_DeadTokenRevealsNothingBeforeTokenCheck()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 910190, slug: "n19-shop");

        using var request = NewRequest(HttpMethod.Get, $"/api/v1/invitations/{_deadInvitationToken}/preview");
        var response = await owner.Client.SendAsync(request);
        var payload = await response.Content.ReadAsStringAsync();

        Assert.True(
            response.StatusCode == HttpStatusCode.Forbidden,
            $"a dead token must be 403, got {(int)response.StatusCode}. Body: {payload}");

        using var document = JsonDocument.Parse(payload);
        var code = document.RootElement.GetProperty("code").GetString();
        Assert.True(code == "invitation_invalid_or_expired", $"expected invitation_invalid_or_expired, got {code}. Body: {payload}");

        Assert.DoesNotContain($"Shop {owner.Slug}", payload, StringComparison.Ordinal);
        Assert.DoesNotContain(owner.Slug, payload, StringComparison.Ordinal);
        Assert.DoesNotContain(owner.TenantId.ToString(), payload, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(owner.TenantId.ToString("N"), payload, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Mints a staff token the way a real invitee would end up with one, without an API for direct staff creation:
    /// authenticate once to materialise the <c>User</c> row, insert the membership, then authenticate again so the
    /// issued token carries <c>tenant_id</c> (a single membership becomes the active tenant at login, §1.4).
    /// </summary>
    private async Task<(Guid UserId, string Token, HttpClient Client)> CreateStaffAsync(
        Guid tenantId,
        long telegramUserId,
        IReadOnlyList<string> permissionCodes)
    {
        var first = await RegisterTelegramUserAsync(telegramUserId);

        using (var scope = _factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var now = DateTimeOffset.UtcNow;

            db.TenantMembers.Add(new TenantMember
            {
                TenantId = tenantId,
                UserId = first.UserId,
                Role = MemberRole.MerchantStaff,
                PermissionsJson = JsonSerializer.Serialize(permissionCodes),
                CreatedAt = now,
                UpdatedAt = now,
            });

            await db.SaveChangesAsync();
        }

        var second = await RegisterTelegramUserAsync(telegramUserId);
        Assert.True(
            second.HasActiveTenant,
            $"setup: the staff token for telegram user {telegramUserId} must carry tenant_id, otherwise the test would " +
            "exercise the tenant-less branch instead of the permission branch");

        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", second.AccessToken);

        return (first.UserId, second.AccessToken, client);
    }

    /// <summary>Authenticates a Telegram user and resolves the <c>Users.Id</c> the membership row needs.</summary>
    private async Task<(Guid UserId, string AccessToken, bool HasActiveTenant)> RegisterTelegramUserAsync(long telegramUserId)
    {
        using var client = _factory.CreateClient();

        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) },
            _json);

        var payload = await login.Content.ReadAsStringAsync();
        Assert.True(
            login.StatusCode == HttpStatusCode.OK,
            $"precondition: telegram login for {telegramUserId} failed with {(int)login.StatusCode}. Body: {payload}");

        using var document = JsonDocument.Parse(payload);
        var root = document.RootElement;
        var accessToken = root.GetProperty("accessToken").GetString()!;
        var hasActiveTenant = root.TryGetProperty("activeTenant", out var activeTenant)
            && activeTenant.ValueKind == JsonValueKind.Object;

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var userId = await db.Users
            .AsNoTracking()
            .Where(user => user.TelegramUserId == telegramUserId)
            .Select(user => user.Id)
            .FirstAsync();

        return (userId, accessToken, hasActiveTenant);
    }

    private async Task<int> CountMembersAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.TenantMembers.CountAsync();
    }

    private async Task<int> CountInvitationsAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);

        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.TenantInvitations.CountAsync();
    }

    private static HttpRequestMessage NewRequest(HttpMethod method, string path, object? body = null)
    {
        var request = new HttpRequestMessage(method, new Uri(path, UriKind.Relative));
        if (body is not null)
        {
            request.Content = JsonContent.Create(body, options: _json);
        }

        return request;
    }

    private static async Task AssertPermissionDeniedAsync(
        HttpResponseMessage response,
        string expectedRequired,
        string scenario)
    {
        var payload = await response.Content.ReadAsStringAsync();

        Assert.True(
            response.StatusCode == HttpStatusCode.Forbidden,
            $"{scenario}: expected 403, got {(int)response.StatusCode}. Body: {payload}");

        using var document = JsonDocument.Parse(payload);
        var root = document.RootElement;

        var code = root.GetProperty("code").GetString();
        Assert.True(code == "permission_denied", $"{scenario}: expected code permission_denied, got {code}. Body: {payload}");

        var required = root.GetProperty("details").GetProperty("required").GetString();
        Assert.True(
            required == expectedRequired,
            $"{scenario}: expected details.required = {expectedRequired}, got {required}. Body: {payload}");
    }

    /// <summary>Flips the last character of the signature, so the token still parses but no longer verifies.</summary>
    private static string FlipSignatureCharacter(string token)
    {
        var separator = token.LastIndexOf('.');
        Assert.True(separator > 0 && separator < token.Length - 1, "precondition: the token must have a signature segment");

        var signature = token[(separator + 1)..];
        var flipped = signature[^1] == 'A' ? 'B' : 'A';

        return string.Concat(token.AsSpan(0, separator + 1), signature.AsSpan(0, signature.Length - 1), new string(flipped, 1));
    }

    private static string NormalizePattern(string? rawPattern)
    {
        var pattern = (rawPattern ?? string.Empty).TrimEnd('/');
        return pattern.Length == 0 ? "/" : pattern;
    }

    private static bool IsMerchantRoute(string pattern) =>
        pattern.Equals(_merchantRoot, StringComparison.Ordinal)
        || pattern.StartsWith(_merchantRoot + "/", StringComparison.Ordinal);
}
