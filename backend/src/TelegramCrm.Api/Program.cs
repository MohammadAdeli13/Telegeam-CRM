using System.Globalization;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Options;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Api.Endpoints;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Digital;
using TelegramCrm.Application.Print;
using TelegramCrm.Infrastructure;
using TelegramCrm.Infrastructure.Auth;
using TelegramCrm.Infrastructure.Campaigns;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Storage;

var builder = WebApplication.CreateBuilder(args);

builder.Services.Configure<JsonOptions>(options =>
{
    options.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
});

builder.Services.AddInfrastructure(builder.Configuration);
builder.Services.AddV060DigitalDelivery();
builder.Services.AddV060Campaigns(builder.Configuration);
builder.Services.AddApiAuthentication(builder.Configuration, builder.Environment);

builder.Services.AddProblemDetails();

// Capability-URL documents and the public-catalog slug gate both live in this cache. The limit is
// expressed in bytes, so every entry must call SetSize or the write throws (ADR-0015 §2.2, plan R5).
builder.Services.AddMemoryCache(options => options.SizeLimit = 64L * 1024 * 1024);
builder.Services.AddScoped<PublicCatalogGate>();

// QuestPDF licence (ADR-0022 §3). The Community licence permits use by organisations with less than
// USD 1M annual gross revenue; this deployment is a single-merchant MVPP operated below that threshold.
// If that ever stops being true the licence must be purchased before the next release — the setting is
// the one place that decision lives.
QuestPDF.Settings.License = QuestPDF.Infrastructure.LicenseType.Community;

// v0.8.0-contract §4.4: a denied permission must answer a body, not an empty 403.
builder.Services.AddSingleton<Microsoft.AspNetCore.Authorization.IAuthorizationMiddlewareResultHandler, TelegramCrm.Api.Authorization.AuthorizationProblemResultHandler>();

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddCrmOpenApi();

// Prepared-share rate limit (ADR D-W2-3): a middleware partition key cannot read a JSON body, so the
// policy is keyed on the telegram_user_id claim instead — the token is mandatory for that endpoint anyway.
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

    options.AddPolicy(PreparedShareEndpoints.RateLimitPolicy, context =>
        RateLimitPartition.GetFixedWindowLimiter(
            context.User.FindFirst(JwtTokenService.TelegramUserIdClaim)?.Value ?? "anon",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 10,
                Window = TimeSpan.FromSeconds(60),
                QueueLimit = 0,
            }));

    // v0.8.0-contract §6.3: the invitation token is a bearer capability, so both invitation-plane routes carry their
    // own budget. Preview is keyed on the client (an authenticated stranger still gets the same budget per address),
    // accept on the caller — the same partition shape the prepared-share policy uses above.
    options.AddPolicy(InvitationEndpoints.PreviewRateLimitPolicy, context =>
        RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "anon",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 30,
                Window = TimeSpan.FromSeconds(60),
                QueueLimit = 0,
            }));

    options.AddPolicy(InvitationEndpoints.AcceptRateLimitPolicy, context =>
        RateLimitPartition.GetFixedWindowLimiter(
            context.User.Identity?.Name
                ?? context.Connection.RemoteIpAddress?.ToString()
                ?? "anon",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 10,
                Window = TimeSpan.FromSeconds(60),
                QueueLimit = 0,
            }));

    options.OnRejected = async (context, cancellationToken) =>
    {
        // The framework's default rejection is an empty 429; the candidate list needs a code and a
        // machine-readable retry hint, so the body is written here.
        var retryAfterSeconds = context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
            ? (int)Math.Ceiling(retryAfter.TotalSeconds)
            : 60;

        var response = context.HttpContext.Response;
        response.StatusCode = StatusCodes.Status429TooManyRequests;
        response.ContentType = "application/problem+json";
        response.Headers.RetryAfter = retryAfterSeconds.ToString(CultureInfo.InvariantCulture);

        var problem = new Microsoft.AspNetCore.Mvc.ProblemDetails
        {
            Status = StatusCodes.Status429TooManyRequests,
            Title = "Too many requests.",
            Detail = $"Too many requests for this operation; retry in {retryAfterSeconds} second(s).",
            Instance = context.HttpContext.Request.Path,
        };

        problem.Extensions["code"] = "rate_limited";
        problem.Extensions["retryAfterSeconds"] = retryAfterSeconds;

        await response.WriteAsJsonAsync(problem, cancellationToken).ConfigureAwait(false);
    };
});

var app = builder.Build();
var openApiOutputPath = OpenApiExporter.GetOutputPath(args);

// Embedded Vazirmatn (ADR-0022 §3): registered once per process, before the first PDF is requested. A
// runtime image without the QuestPDF native libraries still boots — HTML documents keep working and
// `?format=pdf` answers 422 print_pdf_unavailable (contract §C.3) — but the operator hears about it here.
if (!PrintFonts.Register())
{
    app.Logger.PrintPdfNativeUnavailable(PrintFonts.Failure!);
}

app.UseMiddleware<ExceptionHandlingMiddleware>();

// MapOpenApi also registers the document provider used by the contract exporter below.
if (app.Environment.IsDevelopment() || openApiOutputPath is not null)
{
    app.MapOpenApi();
}

// Serve uploaded product, branding, and receipt images from the configured tenant-namespaced storage directory.
if (openApiOutputPath is null)
{
    var storageOptions = app.Services.GetRequiredService<IOptions<FileStorageOptions>>().Value;
    if (!string.IsNullOrWhiteSpace(storageOptions.RootPath))
    {
        var storageRoot = Path.GetFullPath(storageOptions.RootPath);
        Directory.CreateDirectory(storageRoot);

        var requestPath = storageOptions.PublicBaseUrl.StartsWith('/')
            ? storageOptions.PublicBaseUrl.TrimEnd('/')
            : $"/{storageOptions.PublicBaseUrl.TrimEnd('/')}";

        // Wave 10 A-5: `?download=1` must produce an attachment. Static files cannot emit
        // Content-Disposition, so this thin shell sits in front of them with the same root and path;
        // every request without the flag falls straight through untouched. Scope is deliberately the
        // whole public storage root — product images, branding and order receipts already share it and
        // are already readable inline under `/files`, so the flag adds a save-instead-of-preview
        // affordance and no new exposure.
        app.UseMiddleware<MediaDownloadMiddleware>(storageRoot, requestPath);

        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = new PhysicalFileProvider(storageRoot),
            RequestPath = requestPath,
            ServeUnknownFileTypes = false,
        });
    }
}

app.UseAuthentication();

// After UseAuthentication (the implicit UseRouting has already selected the endpoint, so its
// RequireRateLimiting metadata is visible) and before the Mini App gate, so an over-limit request is
// rejected with the deterministic 429 rather than a policy 403/401.
app.UseRateLimiter();

// Mini App-only posture (ADR-0003 §3.1): deny-by-default for every non-exempt path while the
// AppAccess:EnforceTelegramMiniAppOnly flag is on. Exemptions cover health, auth bootstrap,
// the public redirect, the bot webhook, uploaded files and the OpenAPI document.
// Registered BEFORE UseAuthorization on purpose: an authenticated-but-non-Telegram principal
// (e.g. a DevAuth token) must be refused with the deterministic `401 telegram_auth_required`,
// not the framework's `403` from the Merchant policy.
app.UseMiddleware<TmaOnlyEnforcementMiddleware>();

app.UseAuthorization();

// Field-level owner guard (§2.3 enforcement layer 2): after UseAuthorization — the requirement has already read the
// membership row, so the caller's role is on HttpContext.Items and needed no second query — and before the endpoint
// delegate, so no service has tracked or written anything. It path-scopes itself to PATCH /api/v1/merchant/shop/ and
// PUT /api/v1/merchant/settings/; every other request passes through without its body being read.
app.UseMiddleware<OwnerOnlyPayloadGuardMiddleware>();

app.MapHealthEndpoints();
app.MapAuthEndpoints();
app.MapMerchantEndpoints();

// Merchant back-office — every group requires the `Merchant` policy.
app.MapMerchantShopEndpoints();
app.MapStaffEndpoints();
app.MapInvitationEndpoints();
app.MapShippingMethodEndpoints();
app.MapCategoryEndpoints();
app.MapProductEndpoints();
app.MapProductVariantEndpoints();

// v0.10.0 contract §4.1: read-only global taxonomy (JWT-only, non-tenant; no staff permission policy).
app.MapGlobalTaxonomyEndpoints();
app.MapProductImageEndpoints();
app.MapMerchantShareEndpoints();
app.MapCustomerEndpoints();
app.MapTagEndpoints();
app.MapSettingsEndpoints();
app.MapMerchantOrderEndpoints();
app.MapMerchantFeatureEndpoints();
app.MapMerchantChannelEndpoints();
app.MapCouponEndpoints();
app.MapMerchantCampaignEndpoints();

// Storefront & Telegram Bot webhook.
app.MapStorefrontEndpoints();
app.MapWishlistEndpoints();
app.MapNotificationPreferenceEndpoints();
app.MapMerchantDigitalEndpoints();
app.MapPublicDigitalEndpoints();
app.MapTelegramWebhookEndpoints();

// Authenticated prepared-share (Bearer JWT, rate-limited per Telegram user).
app.MapPreparedShareEndpoints();
app.MapSharePageEndpoints();

// Unauthenticated public surface (Mini App redirect resolution).
app.MapPublicEndpoints();

// v0.8.0 contract §2.4 step 5 / §4.1: denial is the default, so a merchant route that carries no
// PermissionRequirement-backed policy is a startup failure rather than a quietly unprotected endpoint. Runs
// unconditionally — every environment, and before the OpenAPI export returns — because a 200 on an unguarded
// merchant route is exactly the defect this wave closes.
// One startup line, so the registered set is observable without reading this file (15 total: the two legacy
// names plus the thirteen PermissionPolicies).
if (app.Logger.IsEnabled(LogLevel.Debug))
{
    app.Logger.AuthorizationPoliciesRegistered(
        AuthenticationSetup.AuthorizationPolicyNames.Count,
        string.Join(", ", AuthenticationSetup.AuthorizationPolicyNames));
}

// Both sources on purpose: `WebApplication`'s own DataSources is where the Map… calls above land, and the DI
// EndpointDataSource is what the runtime composes afterwards. Verified empirically — the DI service alone enumerates
// zero endpoints before app.Run(), which the assertion's vacuity guard turns into a startup failure.
MerchantPermissionMetadataAssertion.Verify(
    [.. app.Services.GetServices<EndpointDataSource>(), .. ((IEndpointRouteBuilder)app).DataSources]);

// Contract generation: `dotnet run --project src/TelegramCrm.Api -- --generate-openapi <path>`
// emits the document from the real endpoint metadata and exits (see contracts/README.md).
if (openApiOutputPath is not null)
{
    app.Urls.Add("http://127.0.0.1:0");
    await app.StartAsync().ConfigureAwait(false);
    try
    {
        await OpenApiExporter.WriteAsync(app.Services, openApiOutputPath).ConfigureAwait(false);
    }
    finally
    {
        await app.StopAsync().ConfigureAwait(false);
    }

    return;
}

// Container / production startup: apply EF Core migrations when Database:AutoMigrate is enabled.
if (app.Configuration.GetValue<bool>("Database:AutoMigrate"))
{
    using var migrationScope = app.Services.CreateScope();
    var dbContext = migrationScope.ServiceProvider.GetRequiredService<CrmDbContext>();
    await dbContext.Database.MigrateAsync().ConfigureAwait(false);

    // v0.11.0 contract §4.1: the guarded post-seed pipeline (M1.0 -> seed 5.0.4 -> M1.3 -> M1.4 -> M1.5).
    // The seeder is invoked INSIDE the pipeline between M1.0 (which deletes the PAV rows of the 5
    // removed v5.0.4 attribute keys and logs the count) and M1.3 — seeding first would let
    // FK_ProductAttributeValues_Attribute ON DELETE CASCADE delete those rows silently. EF migration
    // M1 stays DDL-only, and the whole pipeline runs before the host serves traffic.
    var taxonomyBackfill = migrationScope.ServiceProvider
        .GetRequiredService<TelegramCrm.Infrastructure.Taxonomy.ITaxonomyBackfillPipeline>();
    await taxonomyBackfill.RunAsync().ConfigureAwait(false);
}

app.Run();

/// <summary>Entry point marker so <c>WebApplicationFactory</c> can bind to the assembly.</summary>
public partial class Program;

/// <summary>Startup-only log messages (the PDF native stack probe at boot, contract §C.3).</summary>
internal static partial class StartupLog
{
    [LoggerMessage(
        EventId = 1020,
        Level = LogLevel.Warning,
        Message = "print_pdf_native_unavailable — the QuestPDF native stack could not be loaded; format=pdf will answer 422 print_pdf_unavailable.")]
    public static partial void PrintPdfNativeUnavailable(this ILogger logger, Exception exception);

    [LoggerMessage(
        EventId = 1021,
        Level = LogLevel.Debug,
        Message = "authorization_policies_registered count={Count} names={Names}")]
    public static partial void AuthorizationPoliciesRegistered(this ILogger logger, int count, string names);
}
