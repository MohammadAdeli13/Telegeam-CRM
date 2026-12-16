using System.Globalization;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Options;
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
            Detail = $"At most 10 prepared-share requests are allowed per 60 seconds; retry in {retryAfterSeconds} second(s).",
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

app.MapHealthEndpoints();
app.MapAuthEndpoints();
app.MapMerchantEndpoints();

// Merchant back-office — every group requires the `Merchant` policy.
app.MapMerchantShopEndpoints();
app.MapShippingMethodEndpoints();
app.MapCategoryEndpoints();
app.MapProductEndpoints();
app.MapProductVariantEndpoints();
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
}
