using System.Security.Cryptography;
using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Idempotency;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Orders.TrackingImport;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Merchant order management endpoints — contract v1.2 §4.3.</summary>
public static class MerchantOrderEndpoints
{
    public static IEndpointRouteBuilder MapMerchantOrderEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/orders")
            .WithTags("Merchant.Orders");

        group.MapGet("/", ListAsync)
            .WithName("Merchant_Orders_List")
            .WithSummary("List the shop's orders, newest first.")
            .Produces<PagedResult<OrderSummaryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        // Static subpaths are declared before «/{id:guid}» so a future unconstrained id route can never shadow
        // them (route ordering rule, backend Law 1).
        group.MapGet("/filter-options", GetFilterOptionsAsync)
            .WithName("Merchant_Orders_FilterOptions")
            .WithSummary("Distinct province/city facet values present in the shop's own orders.")
            .Produces<OrderFilterOptionsDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        group.MapPost("/bulk-status", BulkUpdateStatusAsync)
            .WithName("Merchant_Orders_BulkUpdateStatus")
            .WithSummary("Apply one target status to up to 50 orders, reporting each order's outcome.")
            .Produces<BulkOrderStatusResultDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        // Read-only twin of /bulk-status: validates the same batch and writes absolutely nothing, so the UI can
        // show «3 of 5 will be cancelled» before the merchant commits.
        group.MapPost("/bulk-status/preview", PreviewBulkStatusAsync)
            .WithName("Merchant_Orders_BulkUpdateStatusPreview")
            .WithSummary("Report the per-order outcome a bulk status change would produce, without writing.")
            .Produces<BulkOrderStatusPreviewDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        // Tracking import (v0.4.0-contract §2.5). Static subpaths, declared before «/{id:guid}».
        group.MapPost("/tracking-import/preview", PreviewTrackingImportAsync)
            .DisableAntiforgery()
            .WithName("Merchant_Orders_TrackingImportPreview")
            .WithSummary("Parse a CSV/XLSX tracking file and report every row's outcome, without writing.")
            .Produces<TrackingImportPreviewDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        group.MapPost("/tracking-import", ApplyTrackingImportAsync)
            .DisableAntiforgery()
            .WithName("Merchant_Orders_TrackingImport")
            .WithSummary("Apply a CSV/XLSX tracking file, per row or all-or-nothing. Requires Idempotency-Key.")
            .Produces<TrackingImportResultDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        group.MapPost("/print-data", GetPrintDataAsync)
            .WithName("Merchant_Orders_PrintData")
            .WithSummary("Invoice / shipping-label payload for up to 50 orders.")
            .Produces<OrderPrintDataDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        // Server-rendered document + capability URL (v0.3.5-a A.1, ADR-0022). Declared before «/{id:guid}».
        // `?format=html` (default) keeps the pre-wave document, except that the zero-shipping row now reads
        // «رایگان»/Free so the HTML and PDF twins agree (v0.4.1-contract §C.5); `?format=pdf` is the v0.4.1 one.
        // The operation summary is left untouched so the regenerated contract differs by exactly one
        // optional query parameter (v0.4.1-contract §C.6).
        group.MapPost("/print-document", CreatePrintDocumentAsync)
            .WithName("Merchant_Orders_PrintDocument")
            .WithSummary("Render an invoice / shipping-label document and return a short-lived download URL.")
            .Produces<PrintDocumentResult>(StatusCodes.Status201Created)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        group.MapGet("/{id:guid}", GetAsync)
            .WithName("Merchant_Orders_Get")
            .WithSummary("Get full order detail including items, shipping, payment, and timeline.")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        group.MapPatch("/{id:guid}/status", UpdateStatusAsync)
            .WithName("Merchant_Orders_UpdateStatus")
            .WithSummary("Transition an order status using the state machine (supports carrier & tracking on Shipped).")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        // Carrier / tracking edit without a status change (v0.4.0-contract §2.6). Reachable from the tracking
        // import lane and from Quick Table, so the handler accepts either flag.
        group.MapPatch("/{id:guid}/tracking", UpdateOrderTrackingAsync)
            .WithName("Merchant_Orders_UpdateTracking")
            .WithSummary("Set an order's carrier and/or tracking code without changing its status.")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        group.MapPost("/{id:guid}/payment-decision", ReviewPaymentAsync)
            .WithName("Merchant_Orders_ReviewPayment")
            .WithSummary("Approve or reject a submitted card-to-card payment receipt.")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        group.MapGet("/{id:guid}/history", GetHistoryAsync)
            .WithName("Merchant_Orders_GetHistory")
            .WithSummary("Get an order's append-only status timeline.")
            .Produces<IReadOnlyList<OrderStatusHistoryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("orders.read"));

        return app;
    }

    private static async Task<Results<Ok<PagedResult<OrderSummaryDto>>, ProblemHttpResult>> ListAsync(
        OrderService service,
        CancellationToken cancellationToken,
        int? page = null,
        int? pageSize = null,
        string? status = null,
        Guid? customerId = null,
        string? q = null,
        string? paymentStatus = null,
        string? province = null,
        string? city = null,
        Guid? categoryId = null,
        Guid? productId = null,
        DateTimeOffset? fromDate = null,
        DateTimeOffset? toDate = null,
        string? statuses = null,
        string? paymentMethods = null,
        bool? hasTracking = null,
        string? carrier = null,
        Guid? globalCategoryId = null)
    {
        // Contract v0.3.0-c §2.1 pins an inverted range to 400 invalid_date_range. Every other filter
        // rejection keeps its existing DomainException mapping untouched; this one is decided at the boundary
        // because the exception→status table lives outside this lane and its default is 422.
        if (fromDate.HasValue && toDate.HasValue && fromDate.Value > toDate.Value)
        {
            return TypedResults.Problem(
                detail: "'fromDate' must be earlier than or equal to 'toDate'.",
                statusCode: StatusCodes.Status400BadRequest,
                title: "Request could not be completed.",
                extensions: new Dictionary<string, object?> { ["code"] = "invalid_date_range" });
        }

        var result = await service
            .ListMerchantOrdersAsync(
                page,
                pageSize,
                status,
                customerId,
                q,
                paymentStatus,
                province,
                city,
                categoryId,
                productId,
                fromDate,
                toDate,
                statuses,
                paymentMethods,
                hasTracking,
                carrier,
                globalCategoryId,
                cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(result);
    }

    private static async Task<Ok<OrderFilterOptionsDto>> GetFilterOptionsAsync(
        OrderService service,
        CancellationToken cancellationToken)
    {
        var options = await service
            .GetMerchantOrderFilterOptionsAsync(cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(options);
    }

    /// <summary>
    /// Applies one target status to a batch of orders.
    /// </summary>
    /// <remarks>
    /// When the shop has <c>orders.bulkAtomic</c>, omitting <c>mode</c> implies <c>atomic</c> and therefore requires
    /// an <c>Idempotency-Key</c> header — without it the request is <c>400 idempotency_key_required</c>. That is the
    /// frozen v0.4.0 contract (§3) and the reason a pre-v0.4.0 client that omits both must send <c>mode=partial</c>.
    /// </remarks>
    private static async Task<Results<Ok<BulkOrderStatusResultDto>, ValidationProblem>> BulkUpdateStatusAsync(
        BulkOrderStatusRequest request,
        BulkOrderStatusRequestValidator validator,
        OrderBulkStatusService service,
        FeatureFlagService features,
        IdempotencyService idempotency,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var atomicEnabled = await features
            .IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic, cancellationToken)
            .ConfigureAwait(false);

        // With the flag off, omitted «mode» keeps the historical partial behaviour. With the flag on it means
        // atomic, which requires an Idempotency-Key: that is the frozen contract (§3), not an accident, so the
        // InvokeAsync doc states it for clients instead of silently changing the default here.
        var mode = ResolveBulkMode(request.Mode, atomicEnabled);
        var key = httpContext.Request.Headers["Idempotency-Key"].ToString();

        var outcome = mode == BulkStatusModes.Atomic || !string.IsNullOrWhiteSpace(key)
            ? await idempotency
                .ExecuteAsync(
                    IdempotencyService.ScopeOrdersBulkStatus,
                    key,
                    request,
                    async ct => (StatusCodes.Status200OK, await service.UpdateStatusAsync(request, mode, ct).ConfigureAwait(false)),
                    cancellationToken)
                .ConfigureAwait(false)
            : new IdempotentResult<BulkOrderStatusResultDto>(
                StatusCodes.Status200OK,
                await service.UpdateStatusAsync(request, mode, cancellationToken).ConfigureAwait(false),
                Replay: false);

        if (outcome.Replay)
        {
            httpContext.Response.Headers["Idempotent-Replay"] = "true";
        }

        return TypedResults.Ok(outcome.Body);
    }

    private static async Task<Results<Ok<BulkOrderStatusPreviewDto>, ValidationProblem>> PreviewBulkStatusAsync(
        BulkOrderStatusPreviewRequest request,
        BulkOrderStatusPreviewRequestValidator validator,
        OrderBulkStatusService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        // Preview never gates on the flag: it is read-only, and a shop without «orders.bulkAtomic» still needs
        // to see what the partial batch would do. It simply always reports partial semantics.
        var atomicEnabled = await features
            .IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic, cancellationToken)
            .ConfigureAwait(false);

        var mode = string.Equals(request.Mode?.Trim(), BulkStatusModes.Atomic, StringComparison.OrdinalIgnoreCase) &&
            atomicEnabled
                ? BulkStatusModes.Atomic
                : BulkStatusModes.Partial;

        var preview = await service.PreviewAsync(request, mode, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(preview);
    }

    private static async Task<Results<Ok<TrackingImportPreviewDto>, ValidationProblem>> PreviewTrackingImportAsync(
        IFormFile? file,
        string? mode,
        TrackingImportService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features
            .RequireEnabledAsync(FeatureFlagKeys.OrdersTrackingImport, cancellationToken)
            .ConfigureAwait(false);

        var bytes = await ReadImportFileAsync(file, cancellationToken).ConfigureAwait(false);
        var resolvedMode = ResolveImportMode(mode);
        var preview = await service.PreviewAsync(bytes, resolvedMode, cancellationToken).ConfigureAwait(false);

        return TypedResults.Ok(preview);
    }

    private static async Task<Results<Ok<TrackingImportResultDto>, ValidationProblem>> ApplyTrackingImportAsync(
        IFormFile? file,
        string? mode,
        TrackingImportService service,
        IdempotencyService idempotency,
        FeatureFlagService features,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        await features
            .RequireEnabledAsync(FeatureFlagKeys.OrdersTrackingImport, cancellationToken)
            .ConfigureAwait(false);

        var bytes = await ReadImportFileAsync(file, cancellationToken).ConfigureAwait(false);
        var resolvedMode = ResolveImportMode(mode);

        // The file is part of the request identity: two uploads with the same key but different content must not
        // silently share an outcome, so the hash covers the mode and the file's SHA-256.
        var payload = new
        {
            mode = resolvedMode,
            length = bytes.Length,
            sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes)),
        };

        var outcome = await idempotency
            .ExecuteAsync(
                IdempotencyService.ScopeOrdersTrackingImport,
                httpContext.Request.Headers["Idempotency-Key"].ToString(),
                payload,
                async ct => (StatusCodes.Status200OK, await service.ApplyAsync(bytes, resolvedMode, ct).ConfigureAwait(false)),
                cancellationToken)
            .ConfigureAwait(false);

        if (outcome.Replay)
        {
            httpContext.Response.Headers["Idempotent-Replay"] = "true";
        }

        return TypedResults.Ok(outcome.Body);
    }

    private static async Task<Results<Ok<OrderDetailDto>, ValidationProblem>> UpdateOrderTrackingAsync(
        Guid id,
        UpdateOrderTrackingRequest request,
        UpdateOrderTrackingRequestValidator validator,
        OrderService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        // One capability, two lanes: a shop that bought either Quick Table or tracking import may edit tracking.
        await features
            .RequireAnyEnabledAsync(
                new[] { FeatureFlagKeys.OrdersTrackingImport, FeatureFlagKeys.OrdersQuickTable },
                cancellationToken)
            .ConfigureAwait(false);

        await service
            .UpdateTrackingAsync(
                id,
                request.CarrierName,
                request.TrackingCode,
                request.RowVersion,
                new[] { OrderStatus.Preparing, OrderStatus.Shipped },
                notEditableCode: "tracking_not_editable",
                cancellationToken)
            .ConfigureAwait(false);

        var updated = await service.GetMerchantOrderAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    /// <summary>
    /// Resolves the bulk-status mode. Omitted means «atomic when the shop has the flag, partial otherwise», per
    /// v0.4.0-contract §3. Note the consequence for callers: with <c>orders.bulkAtomic</c> on, omitting <c>mode</c>
    /// implies atomic and therefore requires an <c>Idempotency-Key</c> — a v0.3.5 client that never sent one gets
    /// <c>400 idempotency_key_required</c> until it either sends the header or asks for <c>partial</c> explicitly.
    /// </summary>
    private static string ResolveBulkMode(string? requested, bool atomicEnabled)
    {
        if (string.IsNullOrWhiteSpace(requested))
        {
            return atomicEnabled ? BulkStatusModes.Atomic : BulkStatusModes.Partial;
        }

        var mode = requested.Trim();

        if (string.Equals(mode, BulkStatusModes.Partial, StringComparison.OrdinalIgnoreCase))
        {
            return BulkStatusModes.Partial;
        }

        if (string.Equals(mode, BulkStatusModes.Atomic, StringComparison.OrdinalIgnoreCase))
        {
            if (!atomicEnabled)
            {
                throw new DomainException(
                    "feature_disabled",
                    "Atomic bulk updates are not enabled for this shop; remove 'mode' or send 'partial'.",
                    new Dictionary<string, object?> { ["feature"] = FeatureFlagKeys.OrdersBulkAtomic });
            }

            return BulkStatusModes.Atomic;
        }

        throw new DomainException("invalid_mode", $"Unknown mode '{requested}'; use 'atomic' or 'partial'.");
    }

    private static string ResolveImportMode(string? requested)
    {
        if (string.IsNullOrWhiteSpace(requested))
        {
            return BulkStatusModes.Partial;
        }

        var mode = requested.Trim();

        if (string.Equals(mode, BulkStatusModes.Partial, StringComparison.OrdinalIgnoreCase))
        {
            return BulkStatusModes.Partial;
        }

        if (string.Equals(mode, BulkStatusModes.Atomic, StringComparison.OrdinalIgnoreCase))
        {
            return BulkStatusModes.Atomic;
        }

        throw new DomainException("invalid_mode", $"Unknown import mode '{requested}'; use 'atomic' or 'partial'.");
    }

    private static async Task<byte[]> ReadImportFileAsync(IFormFile? file, CancellationToken cancellationToken)
    {
        if (file is null || file.Length == 0)
        {
            throw new DomainException("import_invalid_file", "The 'file' field is required and must not be empty.");
        }

        if (file.Length > TrackingFileParser.MaxBytes)
        {
            throw new DomainException(
                "import_too_large",
                $"The file must be at most {TrackingFileParser.MaxBytes / 1024} KiB.",
                new Dictionary<string, object?> { ["maxBytes"] = TrackingFileParser.MaxBytes });
        }

        using var buffer = new MemoryStream((int)file.Length);
        await file.CopyToAsync(buffer, cancellationToken).ConfigureAwait(false);
        return buffer.ToArray();
    }

    private static async Task<Results<Ok<OrderPrintDataDto>, ValidationProblem>> GetPrintDataAsync(
        OrderPrintDataRequest request,
        OrderPrintDataRequestValidator validator,
        OrderPrintDataService service,
        HttpContext httpContext,
        IConfiguration configuration,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var publicBaseUrl = Infrastructure.PublicBaseUrlResolver.Resolve(httpContext, configuration);
        var data = await service
            .BuildAsync(request, publicBaseUrl, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(data);
    }

    private static async Task<Created<PrintDocumentResult>> CreatePrintDocumentAsync(
        PrintDocumentRequest request,
        string? format,
        OrderPrintDocumentService service,
        HttpContext httpContext,
        IConfiguration configuration,
        CancellationToken cancellationToken)
    {
        // The origin is deployment configuration, never the client's Host header: a merchant must not be
        // able to make the API mint a capability URL pointing at somebody else's domain.
        var publicBaseUrl = Infrastructure.PublicBaseUrlResolver.Resolve(httpContext, configuration);

        var result = await service
            .CreateAsync(request, format, publicBaseUrl, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Created(result.DownloadUrl, result);
    }

    private static async Task<Ok<OrderDetailDto>> GetAsync(
        Guid id,
        OrderService service,
        CancellationToken cancellationToken)
    {
        var order = await service.GetMerchantOrderAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(order);
    }

    private static async Task<Results<Ok<OrderDetailDto>, ValidationProblem>> UpdateStatusAsync(
        Guid id,
        UpdateOrderStatusRequest request,
        UpdateOrderStatusRequestValidator validator,
        OrderService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var updated = await service
            .TransitionMerchantOrderStatusAsync(id, request, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(updated);
    }

    private static async Task<Results<Ok<OrderDetailDto>, ValidationProblem>> ReviewPaymentAsync(
        Guid id,
        PaymentDecisionRequest request,
        PaymentDecisionRequestValidator validator,
        OrderService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var reviewed = await service
            .ReviewOrderPaymentAsync(id, request, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(reviewed);
    }

    private static async Task<Ok<IReadOnlyList<OrderStatusHistoryDto>>> GetHistoryAsync(
        Guid id,
        OrderService service,
        CancellationToken cancellationToken)
    {
        var history = await service.GetMerchantOrderHistoryAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(history);
    }
}
