using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Merchant order management endpoints — contract v1.2 §4.3.</summary>
public static class MerchantOrderEndpoints
{
    public static IEndpointRouteBuilder MapMerchantOrderEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/orders")
            .WithTags("Merchant.Orders")
            .RequireAuthorization("Merchant");

        group.MapGet("/", ListAsync)
            .WithName("Merchant_Orders_List")
            .WithSummary("List the shop's orders, newest first.")
            .Produces<PagedResult<OrderSummaryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest);

        // Static subpaths are declared before «/{id:guid}» so a future unconstrained id route can never shadow
        // them (route ordering rule, backend Law 1).
        group.MapGet("/filter-options", GetFilterOptionsAsync)
            .WithName("Merchant_Orders_FilterOptions")
            .WithSummary("Distinct province/city facet values present in the shop's own orders.")
            .Produces<OrderFilterOptionsDto>(StatusCodes.Status200OK);

        group.MapPost("/bulk-status", BulkUpdateStatusAsync)
            .WithName("Merchant_Orders_BulkUpdateStatus")
            .WithSummary("Apply one target status to up to 50 orders, reporting each order's outcome.")
            .Produces<BulkOrderStatusResultDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status400BadRequest);

        group.MapPost("/print-data", GetPrintDataAsync)
            .WithName("Merchant_Orders_PrintData")
            .WithSummary("Invoice / shipping-label payload for up to 50 orders.")
            .Produces<OrderPrintDataDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound);

        // Server-rendered document + capability URL (v0.3.5-a A.1). Declared before «/{id:guid}».
        group.MapPost("/print-document", CreatePrintDocumentAsync)
            .WithName("Merchant_Orders_PrintDocument")
            .WithSummary("Render an invoice / shipping-label document and return a short-lived download URL.")
            .Produces<PrintDocumentResult>(StatusCodes.Status201Created)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity);

        group.MapGet("/{id:guid}", GetAsync)
            .WithName("Merchant_Orders_Get")
            .WithSummary("Get full order detail including items, shipping, payment, and timeline.")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPatch("/{id:guid}/status", UpdateStatusAsync)
            .WithName("Merchant_Orders_UpdateStatus")
            .WithSummary("Transition an order status using the state machine (supports carrier & tracking on Shipped).")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

        group.MapPost("/{id:guid}/payment-decision", ReviewPaymentAsync)
            .WithName("Merchant_Orders_ReviewPayment")
            .WithSummary("Approve or reject a submitted card-to-card payment receipt.")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

        group.MapGet("/{id:guid}/history", GetHistoryAsync)
            .WithName("Merchant_Orders_GetHistory")
            .WithSummary("Get an order's append-only status timeline.")
            .Produces<IReadOnlyList<OrderStatusHistoryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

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
        DateTimeOffset? toDate = null)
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

    private static async Task<Results<Ok<BulkOrderStatusResultDto>, ValidationProblem>> BulkUpdateStatusAsync(
        BulkOrderStatusRequest request,
        BulkOrderStatusRequestValidator validator,
        OrderBulkStatusService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var result = await service.UpdateStatusAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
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
        OrderPrintDocumentService service,
        HttpContext httpContext,
        IConfiguration configuration,
        CancellationToken cancellationToken)
    {
        // The origin is deployment configuration, never the client's Host header: a merchant must not be
        // able to make the API mint a capability URL pointing at somebody else's domain.
        var publicBaseUrl = Infrastructure.PublicBaseUrlResolver.Resolve(httpContext, configuration);

        var result = await service
            .CreateAsync(request, publicBaseUrl, cancellationToken)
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
