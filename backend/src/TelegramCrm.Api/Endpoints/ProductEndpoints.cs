using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Product and stock endpoints — contract v1.2 §4.3.</summary>
public static class ProductEndpoints
{
    public static IEndpointRouteBuilder MapProductEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/v1/merchant/taxonomy/used-categories",
                (ProductService service, CancellationToken ct) => service.UsedCategoriesAsync(ct))
            .WithTags("Merchant.Products")
            .WithName("Merchant_Taxonomy_UsedCategories")
            .WithSummary("List taxonomy leaves containing this shop's active or inactive products.")
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        var group = app.MapGroup("/api/v1/merchant/products")
            .WithTags("Merchant.Products");

        group.MapGet("/", ListAsync)
            .WithName("Merchant_Products_List")
            .WithSummary("List the shop's products.")
            .Produces<PagedResult<ProductDto>>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        group.MapPost("/", CreateAsync)
            .WithName("Merchant_Products_Create")
            .WithSummary("Create a product.")
            .WithDescription(_productCategoryErrors)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .Produces<ProductDto>(StatusCodes.Status201Created)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        // Declared before the parameterized routes on purpose: a static subpath must never be able to be shadowed by
        // /{id} (W4, ADR-0008 §4).
        group.MapPost("/discount", ApplyBulkDiscountAsync)
            .WithName("Merchant_Products_BulkDiscount")
            .WithDescription("404 global_category_not_found; 422 discount_category_empty (field: globalCategoryId); 400 discount_target_required.")
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .WithSummary("Apply or remove one group discount over a category subtree or an explicit product selection.")
            .Produces<BulkDiscountResultDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));

        group.MapGet("/{id:guid}", GetAsync)
            .WithName("Merchant_Products_Get")
            .WithSummary("Get one product.")
            .Produces<ProductDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        group.MapPatch("/{id:guid}", UpdateAsync)
            .WithName("Merchant_Products_Update")
            .WithSummary("Partially update a product.")
            .WithDescription(_productCategoryErrors)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .Produces<ProductDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapDelete("/{id:guid}", DeleteAsync)
            .WithName("Merchant_Products_Delete")
            .WithSummary("Delete a product that has never been ordered.")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapPost("/{id:guid}/stock-adjust", AdjustStockAsync)
            .WithName("Merchant_Products_AdjustStock")
            .WithSummary("Atomically adjust stock; 409 insufficient_stock if it would go negative.")
            .Produces<StockAdjustResult>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("stock.manage"));

        group.MapGet("/{id:guid}/stock-history", GetStockHistoryAsync)
            .WithName("Merchant_Products_StockHistory")
            .WithSummary("Paged stock ledger of one product; filter=all|manual|orders.")
            .Produces<StockHistoryDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("stock.manage"));

        return app;
    }

    private static async Task<Ok<StockHistoryDto>> GetStockHistoryAsync(
        Guid id,
        ProductService service,
        CancellationToken cancellationToken,
        int? page = null,
        int? pageSize = null,
        string? filter = null)
    {
        var history = await service
            .GetStockHistoryAsync(id, page, pageSize, filter, cancellationToken)
            .ConfigureAwait(false);
        return TypedResults.Ok(history);
    }

    private static async Task<Ok<PagedResult<ProductDto>>> ListAsync(
        ProductService service,
        CancellationToken cancellationToken,
        int? page = null,
        int? pageSize = null,

        string? q = null,
        bool? isActive = null,
        string? sortBy = null,
        bool? onSaleOnly = null,
        int? lowStockBelow = null,
        Guid? globalCategoryId = null)
    {
        var result = await service
            .ListAsync(
                page,
                pageSize,

                q,
                isActive,
                sortBy,
                onSaleOnly,
                lowStockBelow,
                globalCategoryId,
                cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(result);
    }

    private const string _productCategoryErrors = "Required globalCategoryId: 422 global_category_required, invalid_global_category_id or global_category_not_selectable; 404 global_category_not_found.";

    private static async Task<Results<Created<ProductDto>, ValidationProblem>> CreateAsync(
        CreateProductRequest request,
        CreateProductRequestValidator validator,
        ProductService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var created = await service.CreateAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Created($"/api/v1/merchant/products/{created.Id}", created);
    }

    private static async Task<Ok<ProductDto>> GetAsync(
        Guid id,
        ProductService service,
        CancellationToken cancellationToken)
    {
        var product = await service.GetAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(product);
    }

    private static async Task<Ok<BulkDiscountResultDto>> ApplyBulkDiscountAsync(
        BulkDiscountRequest request,
        BulkDiscountService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ApplyAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Results<Ok<ProductDto>, ValidationProblem>> UpdateAsync(
        Guid id,
        UpdateProductRequest request,
        UpdateProductRequestValidator validator,
        ProductService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var updated = await service.UpdateAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    private static async Task<NoContent> DeleteAsync(
        Guid id,
        ProductService service,
        CancellationToken cancellationToken)
    {
        await service.DeleteAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Results<Ok<StockAdjustResult>, ValidationProblem>> AdjustStockAsync(
        Guid id,
        StockAdjustRequest request,
        StockAdjustRequestValidator validator,
        ProductService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var result = await service.AdjustStockAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }
}
