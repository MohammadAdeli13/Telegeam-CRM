using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Staff;
using TelegramCrm.Infrastructure.Auth;

namespace TelegramCrm.Api.Infrastructure;

/// <summary>Wires JWT bearer authentication and the Development-only DevAuth scheme.</summary>
public static class AuthenticationSetup
{
    public const string DevAuthScheme = "DevAuth";

    /// <summary>The legacy tenant-snapshot policy. Insufficient metadata for a merchant route (§2.4 step 5).</summary>
    public const string MerchantPolicyName = "Merchant";

    /// <summary>Operator-only policy.</summary>
    public const string PlatformAdminPolicyName = "PlatformAdmin";

    /// <summary>
    /// Every policy name this setup registers, in registration order: the two legacy names plus the fifteen-of-fifteen
    /// of the v0.8.0 layer (<c>owner-only</c>, <c>merchant-member</c>, eleven <c>perm:&lt;code&gt;</c>). Logged once at
    /// startup and asserted by the test matrix, so the registration loop and the route table cannot drift.
    /// </summary>
    public static IReadOnlyList<string> AuthorizationPolicyNames { get; } =
    [
        MerchantPolicyName,
        PlatformAdminPolicyName,
        .. PermissionPolicies.All,
    ];

    public static IServiceCollection AddApiAuthentication(
        this IServiceCollection services,
        IConfiguration configuration,
        IHostEnvironment environment)
    {
        var allowDevBypass = configuration.GetValue<bool>("Auth:AllowDevBypass");

        // Hard guard: the bypass can never be enabled in a deployed environment (§5.5).
        if (allowDevBypass && !environment.IsDevelopment())
        {
            throw new InvalidOperationException(
                "Auth:AllowDevBypass may only be enabled when ASPNETCORE_ENVIRONMENT=Development.");
        }

        services.Configure<AppAccessOptions>(options =>
        {
            configuration.GetSection(AppAccessOptions.SectionName).Bind(options);

            // Deployment override: APP_ENFORCE_TMA_ONLY wins over the JSON default.
            if (bool.TryParse(configuration[AppAccessOptions.EnforceEnvironmentVariable], out var enforced))
            {
                options.EnforceTelegramMiniAppOnly = enforced;
            }
        });

        // Contradictory configuration: the gate rejects every non-Telegram principal, so a dev
        // bypass could never authenticate anything. Fail fast instead of disabling either silently.
        if (IsTelegramMiniAppEnforced(configuration) && allowDevBypass)
        {
            throw new InvalidOperationException(
                $"{AppAccessOptions.SectionName}:{nameof(AppAccessOptions.EnforceTelegramMiniAppOnly)} (or {AppAccessOptions.EnforceEnvironmentVariable}) " +
                "cannot be combined with Auth:AllowDevBypass=true.");
        }

        // Fail fast on a missing/short signing key, but bind the actual values lazily so
        // the bearer handler always sees the final configuration (including test overrides).
        var startupJwt = configuration.GetSection(JwtOptions.SectionName).Get<JwtOptions>() ?? new JwtOptions();
        if (string.IsNullOrWhiteSpace(startupJwt.Secret) || Encoding.UTF8.GetByteCount(startupJwt.Secret) < 32)
        {
            throw new InvalidOperationException(
                "Jwt:Secret is required and must be at least 32 bytes (set JWT_SECRET).");
        }

        var builder = services.AddAuthentication(options =>
        {
            options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
            options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
        });

        builder.AddJwtBearer();

        services
            .AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
            .Configure<IOptions<JwtOptions>>((options, jwtAccessor) =>
            {
                var jwt = jwtAccessor.Value;

                options.MapInboundClaims = false;
                options.TokenValidationParameters = new TokenValidationParameters
                {
                    ValidateIssuer = true,
                    ValidIssuer = jwt.Issuer,
                    ValidateAudience = true,
                    ValidAudience = jwt.Audience,
                    ValidateIssuerSigningKey = true,
                    IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwt.Secret)),
                    ValidateLifetime = true,
                    ClockSkew = TimeSpan.FromSeconds(30),
                    NameClaimType = "sub",
                    RoleClaimType = JwtTokenService.RoleClaim,
                };
            });

        if (allowDevBypass && environment.IsDevelopment())
        {
            builder.AddScheme<AuthenticationSchemeOptions, DevAuthHandler>(DevAuthScheme, _ => { });
        }

        services.AddAuthorization(options =>
        {
            options.AddPolicy(MerchantPolicyName, policy => policy
                .RequireAuthenticatedUser()
                .RequireAssertion(ctx => ctx.User.HasClaim(c => c.Type == JwtTokenService.TenantIdClaim)));

            options.AddPolicy(PlatformAdminPolicyName, policy => policy
                .RequireAuthenticatedUser()
                .RequireClaim(JwtTokenService.RoleClaim, "PlatformAdmin"));

            // v0.8.0 contract §4.1: the policy names are only how route metadata points at one requirement type and
            // one handler. The decision itself lives in PermissionAuthorizationHandler (fresh TenantMembers read).
            // §2.3: the non-delegable owner surface — Role == MerchantOwner; no catalogue code can unlock it.
            options.AddPolicy(PermissionPolicies.OwnerOnly, policy => policy
                .RequireAuthenticatedUser()
                .AddRequirements(PermissionRequirement.OwnerOnlyRequirement()));

            // §2.5 "member": a membership row exists, whatever the role and whatever the array holds.
            options.AddPolicy(PermissionPolicies.MerchantMember, policy => policy
                .RequireAuthenticatedUser()
                .AddRequirements(PermissionRequirement.MemberOnly()));

            // §2.1: generated from the catalogue, never hand-written, so a twelfth code cannot be forgotten here.
            foreach (var code in PermissionCatalog.All)
            {
                options.AddPolicy(PermissionPolicies.For(code), policy => policy
                    .RequireAuthenticatedUser()
                    .AddRequirements(new PermissionRequirement(code)));
            }
        });

        // Scoped, not singleton: the handler depends on the scoped IAppDbContext. A singleton would either fail
        // Development scope validation or serve one request's membership row to the next (§4.1's failure mode).
        services.AddScoped<IAuthorizationHandler, PermissionAuthorizationHandler>();

        return services;
    }

    private static bool IsTelegramMiniAppEnforced(IConfiguration configuration)
    {
        if (bool.TryParse(configuration[AppAccessOptions.EnforceEnvironmentVariable], out var enforced))
        {
            return enforced;
        }

        return configuration.GetValue<bool>(
            $"{AppAccessOptions.SectionName}:{nameof(AppAccessOptions.EnforceTelegramMiniAppOnly)}");
    }
}
