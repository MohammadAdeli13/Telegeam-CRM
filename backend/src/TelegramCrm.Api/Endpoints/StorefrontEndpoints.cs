using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Customer storefront endpoints — contract v1.2 §4.4.</summary>
public static class StorefrontEndpoints
{
    public static IEndpointRouteBuilder MapStorefrontEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/storefront/{shopSlug}")
            .WithTags("Storefront")
            .AddEndpointFilter<StorefrontTenantFilter>();

        // Public storefront read endpoints.
        group.MapGet("/", GetShopAsync)
            .WithName("Storefront_GetShop")
            .WithSummary("Get public information for an active shop.")
            .AllowAnonymous()
            .Produces<StorefrontShopDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/shipping-methods", ListShippingMethodsAsync)
            .WithName("Storefront_ShippingMethods_List")
            .WithSummary("List active delivery methods for a shop.")
            .AllowAnonymous()
            .Produces<IReadOnlyList<StorefrontShippingMethodDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/categories", ListCategoriesAsync)
            .WithName("Storefront_Categories_List")
            .WithSummary("List active categories for a shop.")
            .AllowAnonymous()
            .Produces<IReadOnlyList<StorefrontCategoryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // v0.11.0 §4.2 (owner decision D2): grouped global-taxonomy chips, additive in PR-1 so the
        // untouched frontend keeps reading the legacy flat /categories array until PR-2.
        group.MapGet("/category-groups", ListCategoryGroupsAsync)
            .WithName("Storefront_CategoryGroups_List")
            .WithSummary("List active global-taxonomy chip groups for a shop.")
            .AllowAnonymous()
            .Produces<StorefrontCategoryGroupsDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/products", ListProductsAsync)
            .WithName("Storefront_Products_List")
            .WithSummary("List active products for a shop, optionally sorted and filtered.")
            .AllowAnonymous()
            .Produces<PagedResult<StorefrontProductSummaryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // `id` is either the product GUID or the 22-character Mini App short id (ADR-0003 §3.6).
        group.MapGet("/products/{id}", GetProductAsync)
            .WithName("Storefront_Products_Get")
            .WithSummary("Get active product details including images.")
            .AllowAnonymous()
            .Produces<StorefrontProductDetailDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // Authenticated customer addresses.
        group.MapGet("/addresses", ListAddressesAsync)
            .WithName("Storefront_Addresses_List")
            .WithSummary("List the authenticated customer's saved delivery addresses.")
            .RequireAuthorization()
            .Produces<IReadOnlyList<CustomerAddressDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPost("/addresses", CreateAddressAsync)
            .WithName("Storefront_Addresses_Create")
            .WithSummary("Add a saved delivery address for the authenticated customer.")
            .RequireAuthorization()
            .Produces<CustomerAddressDto>(StatusCodes.Status201Created)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPatch("/addresses/{id:guid}", UpdateAddressAsync)
            .WithName("Storefront_Addresses_Update")
            .WithSummary("Update one of the customer's saved addresses.")
            .RequireAuthorization()
            .Produces<CustomerAddressDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapDelete("/addresses/{id:guid}", DeleteAddressAsync)
            .WithName("Storefront_Addresses_Delete")
            .WithSummary("Delete one of the customer's saved addresses.")
            .RequireAuthorization()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPost("/addresses/{id:guid}/default", SetDefaultAddressAsync)
            .WithName("Storefront_Addresses_SetDefault")
            .WithSummary("Mark a saved address as the customer's default.")
            .RequireAuthorization()
            .Produces<CustomerAddressDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // Authenticated customer cart and order endpoints.
        group.MapPost("/cart/validate", ValidateCartAsync)
            .WithName("Storefront_Cart_Validate")
            .WithSummary("Validate cart items against current stock, prices, and optional shipping fee.")
            .RequireAuthorization()
            .Produces<CartValidationResponse>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity);

        group.MapPost("/coupons/validate", ValidateCouponAsync)
            .WithName("Storefront_Coupons_Validate")
            .WithSummary("Validate a coupon against current cart prices and shipping.")
            .RequireAuthorization()
            .Produces<CouponPreviewDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity);

        group.MapPost("/orders", PlaceOrderAsync)
            .WithName("Storefront_Orders_Place")
            .WithSummary("Place an order atomically (Idempotency-Key header mandatory).")
            .RequireAuthorization()
            .Produces<OrderDetailDto>(StatusCodes.Status201Created)
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity);

        group.MapGet("/orders", ListMyOrdersAsync)
            .WithName("Storefront_Orders_List")
            .WithSummary("List the authenticated customer's own orders in this shop.")
            .RequireAuthorization()
            .Produces<PagedResult<OrderSummaryDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/orders/{id:guid}", GetMyOrderAsync)
            .WithName("Storefront_Orders_Get")
            .WithSummary("Get the authenticated customer's own order detail and timeline.")
            .RequireAuthorization()
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPost("/orders/{id:guid}/receipt", UploadReceiptAsync)
            .WithName("Storefront_Orders_UploadReceipt")
            .WithSummary("Upload a card-to-card payment receipt image (multipart/form-data, field 'file').")
            .RequireAuthorization()
            .DisableAntiforgery()
            .Accepts<IFormFile>("multipart/form-data")
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status415UnsupportedMediaType)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity);

        group.MapPost("/orders/{id:guid}/cancel", CancelMyOrderAsync)
            .WithName("Storefront_Orders_Cancel")
            .WithSummary("Cancel the customer's own cancellable order and restore stock.")
            .RequireAuthorization()
            .Produces<OrderDetailDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

        return app;
    }

    private static async Task<Ok<StorefrontShopDto>> GetShopAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var shop = await service.GetShopAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(shop);
    }

    private static async Task<Ok<IReadOnlyList<StorefrontShippingMethodDto>>> ListShippingMethodsAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var methods = await service.ListShippingMethodsAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(methods);
    }

    private static async Task<Ok<IReadOnlyList<StorefrontCategoryDto>>> ListCategoriesAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var categories = await service.ListCategoriesAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(categories);
    }

    private static async Task<Ok<StorefrontCategoryGroupsDto>> ListCategoryGroupsAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var groups = await service.ListCategoryGroupsAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(groups);
    }

    private static async Task<Ok<PagedResult<StorefrontProductSummaryDto>>> ListProductsAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken,
        int? page = null,
        int? pageSize = null,
        // PR-1 compatibility (locked): the legacy `categoryId` filter stays alive alongside the new
        // `globalCategoryId` subtree filter so the untouched frontend keeps filtering; PR-2 moves the
        // FE onto `globalCategoryId` and PR-3 deletes the legacy parameter.
        Guid? categoryId = null,
        Guid? globalCategoryId = null,
        string? q = null,
        string? sortBy = null,
        bool? inStockOnly = null,
        decimal? minPrice = null,
        decimal? maxPrice = null,
        bool? onSaleOnly = null)
    {
        _ = shopSlug;
        var result = await service
            .ListProductsAsync(
                page,
                pageSize,
                categoryId,
                globalCategoryId,
                q,
                sortBy,
                inStockOnly,
                minPrice,
                maxPrice,
                onSaleOnly,
                cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(result);
    }

    private static async Task<Ok<StorefrontProductDetailDto>> GetProductAsync(
        string shopSlug,
        string id,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var product = await service.GetProductAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(product);
    }

    private static async Task<Ok<IReadOnlyList<CustomerAddressDto>>> ListAddressesAsync(
        string shopSlug,
        CustomerAddressService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var addresses = await service.ListAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(addresses);
    }

    private static async Task<Results<Created<CustomerAddressDto>, ValidationProblem>> CreateAddressAsync(
        string shopSlug,
        CreateCustomerAddressRequest request,
        CreateCustomerAddressRequestValidator validator,
        CustomerAddressService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var created = await service.CreateAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Created($"/api/v1/storefront/{shopSlug}/addresses/{created.Id}", created);
    }

    private static async Task<Results<Ok<CustomerAddressDto>, ValidationProblem>> UpdateAddressAsync(
        string shopSlug,
        Guid id,
        UpdateCustomerAddressRequest request,
        UpdateCustomerAddressRequestValidator validator,
        CustomerAddressService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var updated = await service.UpdateAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    private static async Task<NoContent> DeleteAddressAsync(
        string shopSlug,
        Guid id,
        CustomerAddressService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        await service.DeleteAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<CustomerAddressDto>> SetDefaultAddressAsync(
        string shopSlug,
        Guid id,
        CustomerAddressService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var updated = await service.SetDefaultAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    private static async Task<Results<Ok<CartValidationResponse>, ValidationProblem>> ValidateCartAsync(
        string shopSlug,
        ValidateCartRequest request,
        ValidateCartRequestValidator validator,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var result = await service.ValidateCartAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Results<Ok<CouponPreviewDto>, ValidationProblem>> ValidateCouponAsync(
        string shopSlug,
        CouponPreviewRequest request,
        CouponPreviewRequestValidator validator,
        CouponPreviewService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        return TypedResults.Ok(await service.ValidateAsync(request, cancellationToken).ConfigureAwait(false));
    }

    private static async Task<Results<Created<OrderDetailDto>, Ok<OrderDetailDto>, ValidationProblem>> PlaceOrderAsync(
        string shopSlug,
        [FromHeader(Name = "Idempotency-Key")] string? idempotencyKey,
        PlaceOrderRequest request,
        PlaceOrderRequestValidator validator,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var (order, created) = await service
            .PlaceOrderAsync(request, idempotencyKey, cancellationToken)
            .ConfigureAwait(false);

        return created
            ? TypedResults.Created($"/api/v1/storefront/{shopSlug}/orders/{order.Id}", order)
            : TypedResults.Ok(order);
    }

    private static async Task<Ok<PagedResult<OrderSummaryDto>>> ListMyOrdersAsync(
        string shopSlug,
        StorefrontService service,
        CancellationToken cancellationToken,
        int? page = null,
        int? pageSize = null)
    {
        _ = shopSlug;
        var result = await service.ListMyOrdersAsync(page, pageSize, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<OrderDetailDto>> GetMyOrderAsync(
        string shopSlug,
        Guid id,
        StorefrontService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var order = await service.GetMyOrderAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(order);
    }

    private static async Task<Ok<OrderDetailDto>> UploadReceiptAsync(
        string shopSlug,
        Guid id,
        IFormFile file,
        OrderService orderService,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        await using var stream = file.OpenReadStream();
        var updated = await orderService
            .SubmitCustomerReceiptAsync(id, file.ContentType, file.Length, stream, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(updated);
    }

    private static async Task<Results<Ok<OrderDetailDto>, ValidationProblem>> CancelMyOrderAsync(
        string shopSlug,
        Guid id,
        CancelOrderRequestValidator validator,
        OrderService orderService,
        CancellationToken cancellationToken,
        CancelOrderRequest? request = null)
    {
        _ = shopSlug;
        if (request is not null)
        {
            var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
            if (problem is not null)
            {
                return problem;
            }
        }

        var cancelled = await orderService
            .CancelCustomerOrderAsync(id, request, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(cancelled);
    }
}
