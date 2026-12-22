using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Taxonomy;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Merchant product-variant endpoints (v0.7.0 §3.1) under <c>/api/v1/merchant/products/{id}/variants</c>.
/// The nested <c>reorder</c> literal is declared before the parameterized variant routes so it can never be
/// shadowed; there is deliberately no <c>GET …/{variantId}</c> — the list is the only read (§3.1).
/// </summary>
public static class ProductVariantEndpoints
{
    public static IEndpointRouteBuilder MapProductVariantEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/products")
            .WithTags("Merchant Products");

        group.MapGet("/{id:guid}/variants", ListAsync)
            .WithName("Merchant_ProductVariants_List")
            .Produces<IReadOnlyList<ProductVariantDto>>()
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        // v0.10.0 §3.3: static literal under /variants declared before any parameterized variant route.
        group.MapGet("/{id:guid}/variants/preset-axes", GetPresetAxesAsync)
            .WithName("Merchant_ProductVariants_PresetAxes")
            .Produces<PresetAxesDto>()
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        group.MapPost("/{id:guid}/variants/reorder", ReorderAsync)
            .WithName("Merchant_ProductVariants_Reorder")
            .Produces<IReadOnlyList<ProductVariantDto>>()
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapPost("/{id:guid}/variants", CreateAsync)
            .WithName("Merchant_ProductVariants_Create")
            .Produces<ProductVariantDto>(StatusCodes.Status201Created)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        // PR-1: atomic multi-variant create in one transaction (perm: products.manage).
        group.MapPost("/{id:guid}/variants/bulk", BulkCreateAsync)
            .WithName("Merchant_ProductVariants_BulkCreate")
            .Produces<IReadOnlyList<ProductVariantDto>>(StatusCodes.Status201Created)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapPatch("/{id:guid}/variants/{variantId:guid}", UpdateAsync)
            .WithName("Merchant_ProductVariants_Update")
            .Produces<ProductVariantDto>()
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapDelete("/{id:guid}/variants/{variantId:guid}", DeleteAsync)
            .WithName("Merchant_ProductVariants_Delete")
            .Produces(StatusCodes.Status204NoContent)
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapPost("/{id:guid}/variants/{variantId:guid}/activate", ActivateAsync)
            .WithName("Merchant_ProductVariants_Activate")
            .Produces<ProductVariantDto>()
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        group.MapPost("/{id:guid}/variants/{variantId:guid}/deactivate", DeactivateAsync)
            .WithName("Merchant_ProductVariants_Deactivate")
            .Produces<ProductVariantDto>()
            .RequireAuthorization(PermissionPolicies.For("products.manage"));

        // PR-1 corrective F1: the variant-scoped twin of POST /{id}/stock-adjust (which answers
        // 422 stock_managed_by_code_pool for a variant product when SyncStockWithCodePool is true).
        group.MapPost("/{id:guid}/variants/{variantId:guid}/stock-adjust", AdjustStockAsync)
            .WithName("Merchant_ProductVariants_AdjustStock")
            .WithSummary("Atomically adjust one variant's stock; 409 insufficient_stock if it would go negative.")
            .Produces<ProductVariantDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("stock.manage"));

        return app;
    }

    private static async Task<Ok<IReadOnlyList<ProductVariantDto>>> ListAsync(
        Guid id,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ListAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<PresetAxesDto>> GetPresetAxesAsync(
        Guid id,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var result = await service.GetPresetAxesAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Results<Ok<IReadOnlyList<ProductVariantDto>>, ValidationProblem>> ReorderAsync(
        Guid id,
        ReorderProductVariantsRequest request,
        ReorderProductVariantsRequestValidator validator,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var result = await service.ReorderAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Results<Created<ProductVariantDto>, ValidationProblem>> CreateAsync(
        Guid id,
        UpsertProductVariantRequest request,
        UpsertProductVariantRequestValidator validator,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var created = await service.CreateAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Created($"/api/v1/merchant/products/{id}/variants/{created.Id}", created);
    }

    private static async Task<Results<Ok<ProductVariantDto>, ValidationProblem>> UpdateAsync(
        Guid id,
        Guid variantId,
        UpsertProductVariantRequest request,
        UpsertProductVariantRequestValidator validator,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var updated = await service.UpdateAsync(id, variantId, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    private static async Task<NoContent> DeleteAsync(
        Guid id,
        Guid variantId,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        await service.DeleteAsync(id, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<ProductVariantDto>> ActivateAsync(
        Guid id,
        Guid variantId,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var result = await service.SetActiveAsync(id, variantId, isActive: true, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<ProductVariantDto>> DeactivateAsync(
        Guid id,
        Guid variantId,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var variant = await service.SetActiveAsync(id, variantId, isActive: false, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(variant);
    }

    private static async Task<Results<Ok<ProductVariantDto>, ValidationProblem>> AdjustStockAsync(
        Guid id,
        Guid variantId,
        StockAdjustRequest request,
        StockAdjustRequestValidator validator,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var variant = await service.AdjustStockAsync(id, variantId, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(variant);
    }

    private static async Task<Results<Created<IReadOnlyList<ProductVariantDto>>, ValidationProblem>> BulkCreateAsync(
        Guid id,
        BulkCreateVariantsRequest request,
        BulkCreateVariantsRequestValidator validator,
        ProductVariantService service,
        CancellationToken cancellationToken)
    {
        var validationResult = await validator.ValidateAsync(request, cancellationToken).ConfigureAwait(false);
        if (!validationResult.IsValid)
        {
            throw new TelegramCrm.Domain.Exceptions.DomainException(
                "validation_error",
                "One or more validation errors failed.",
                new Dictionary<string, object?> { ["errors"] = validationResult.ToDictionary() });
        }

        var created = await service.CreateBulkAsync(id, request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Created($"/api/v1/merchant/products/{id}/variants/bulk", created);
    }
}
