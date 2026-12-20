using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Digital;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Merchant digital-delivery endpoints (v0.6.0-contract §8.2, routes 11–17).
/// </summary>
/// <remarks>
/// Every route is merchant-authenticated and tenant-scoped. Ownership failures answer <c>404 product_not_found</c> /
/// <c>404 order_not_found</c>, never 403 (§5.2), so a foreign id and a missing one are indistinguishable. Code values
/// leave this surface masked unless the caller passes <c>reveal=true</c> (§5.1).
/// </remarks>
public static class MerchantDigitalEndpoints
{
    public static IEndpointRouteBuilder MapMerchantDigitalEndpoints(this IEndpointRouteBuilder app)
    {
        var product = app.MapGroup("/api/v1/merchant/products/{productId:guid}/digital-delivery")
            .WithTags("Merchant.DigitalDelivery");

        product.MapGet("/", GetConfigAsync)
            .WithName("Merchant_DigitalDelivery_GetConfig")
            .WithSummary("Read the product's digital-delivery configuration.")
            .Produces<DigitalDeliveryConfigDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("products.read"));
        product.MapPut("/", UpdateConfigAsync)
            .WithName("Merchant_DigitalDelivery_UpdateConfig")
            .WithSummary("Create or replace the digital-delivery configuration (delivery type, static text, note, stock sync).")
            .Produces<DigitalDeliveryConfigDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        product.MapPost("/file", UploadFileAsync)
            .WithName("Merchant_DigitalDelivery_UploadFile")
            .WithSummary("Upload the deliverable file (multipart/form-data, field 'file'); switches the product to file delivery.")
            .DisableAntiforgery()
            .Accepts<IFormFile>("multipart/form-data")
            .Produces<DigitalDeliveryConfigDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status415UnsupportedMediaType)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        // Codes live under the same product scope but keep their own group so the route reads naturally.
        var codes = app.MapGroup("/api/v1/merchant/products/{productId:guid}/digital-codes")
            .WithTags("Merchant.DigitalDelivery");

        codes.MapPost("/", AddCodesAsync)
            .WithName("Merchant_DigitalCodes_Import")
            .WithSummary("Bulk-import codes (at most 5000 per call); duplicates and unusable values are reported, not rejected.")
            .Produces<AddDigitalCodesResult>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        codes.MapGet("/", ListCodesAsync)
            .WithName("Merchant_DigitalCodes_List")
            .WithSummary("Page through the pool; values are masked unless reveal=true.")
            .Produces<DigitalCodePageDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        codes.MapDelete("/{codeId:guid}", DeleteCodeAsync)
            .WithName("Merchant_DigitalCodes_Delete")
            .WithSummary("Delete an unclaimed code; a claimed one is part of an order's history.")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        app.MapPost("/api/v1/merchant/orders/{orderId:guid}/digital-delivery/retry", RetryAsync)
            .WithTags("Merchant.DigitalDelivery")
            .WithName("Merchant_DigitalDelivery_Retry")
            .WithSummary("Retry every failed or out-of-stock item of the order and report what happened.")
            .Produces<RetryDigitalDeliveryResult>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("orders.manage"));

        return app;
    }

    private static async Task<Ok<DigitalDeliveryConfigDto>> GetConfigAsync(
        Guid productId,
        Guid? variantId,
        DigitalConfigService service,
        CancellationToken cancellationToken)
    {
        var config = await service.GetAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(config);
    }

    private static async Task<Ok<DigitalDeliveryConfigDto>> UpdateConfigAsync(
        Guid productId,
        Guid? variantId,
        UpdateDigitalDeliveryRequest request,
        DigitalConfigService service,
        CancellationToken cancellationToken)
    {
        var config = await service.UpdateAsync(productId, variantId, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(config);
    }

    private static async Task<Ok<DigitalDeliveryConfigDto>> UploadFileAsync(
        Guid productId,
        Guid? variantId,
        IFormFile file,
        DigitalConfigService service,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(file);

        await using var content = file.OpenReadStream();
        var config = await service
            .UploadFileAsync(productId, variantId, file.FileName, file.ContentType, file.Length, content, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(config);
    }

    private static async Task<Ok<AddDigitalCodesResult>> AddCodesAsync(
        Guid productId,
        Guid? variantId,
        AddDigitalCodesRequest request,
        DigitalCodeService service,
        CancellationToken cancellationToken)
    {
        var result = await service.AddAsync(productId, variantId, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<DigitalCodePageDto>> ListCodesAsync(
        Guid productId,
        Guid? variantId,
        DigitalCodeService service,
        CancellationToken cancellationToken,
        int page = 1,
        int pageSize = 50,
        bool? claimed = null,
        bool reveal = false)
    {
        var result = await service
            .ListAsync(productId, variantId, page, pageSize, claimed, reveal, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(result);
    }

    private static async Task<NoContent> DeleteCodeAsync(
        Guid productId,
        Guid codeId,
        Guid? variantId,
        DigitalCodeService service,
        CancellationToken cancellationToken)
    {
        await service.DeleteAsync(productId, codeId, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<RetryDigitalDeliveryResult>> RetryAsync(
        Guid orderId,
        DigitalDeliveryService service,
        CancellationToken cancellationToken)
    {
        var result = await service.RetryOrderAsync(orderId, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }
}
