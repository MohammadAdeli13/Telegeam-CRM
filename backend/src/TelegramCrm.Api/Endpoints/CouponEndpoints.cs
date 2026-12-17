using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Merchant coupon management endpoints.</summary>
public static class CouponEndpoints
{
    public static IEndpointRouteBuilder MapCouponEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/coupons")
            .WithTags("Merchant.Coupons");
        group.MapGet("/", ListAsync).WithName("Merchant_Coupons_List").WithSummary("List the shop's coupons.")
            .Produces<PagedResult<CouponDto>>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));
        group.MapPost("/", CreateAsync).WithName("Merchant_Coupons_Create").WithSummary("Create a coupon.")
            .Produces<CouponDto>(StatusCodes.Status201Created).ProducesValidationProblem().ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));
        group.MapGet("/{id:guid}", GetAsync).WithName("Merchant_Coupons_Get").WithSummary("Get one coupon.")
            .Produces<CouponDto>(StatusCodes.Status200OK).ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));
        group.MapPatch("/{id:guid}", UpdateAsync).WithName("Merchant_Coupons_Update").WithSummary("Partially update a coupon.")
            .Produces<CouponDto>(StatusCodes.Status200OK).ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));
        group.MapDelete("/{id:guid}", DeleteAsync).WithName("Merchant_Coupons_Delete").WithSummary("Delete a coupon without changing order history.")
            .Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("discounts.manage"));
        return app;
    }

    private static async Task<Ok<PagedResult<CouponDto>>> ListAsync(CouponService service, CancellationToken cancellationToken, int? page = null, int? pageSize = null, bool? isActive = null, string? q = null) =>
        TypedResults.Ok(await service.ListAsync(page, pageSize, isActive, q, cancellationToken).ConfigureAwait(false));

    private static async Task<Results<Created<CouponDto>, ValidationProblem>> CreateAsync(CreateCouponRequest request, CreateCouponRequestValidator validator, CouponService service, CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var created = await service.CreateAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Created($"/api/v1/merchant/coupons/{created.Id}", created);
    }

    private static async Task<Ok<CouponDto>> GetAsync(Guid id, CouponService service, CancellationToken cancellationToken) =>
        TypedResults.Ok(await service.GetAsync(id, cancellationToken).ConfigureAwait(false));

    private static async Task<Results<Ok<CouponDto>, ValidationProblem>> UpdateAsync(Guid id, UpdateCouponRequest request, UpdateCouponRequestValidator validator, CouponService service, CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        return TypedResults.Ok(await service.UpdateAsync(id, request, cancellationToken).ConfigureAwait(false));
    }

    private static async Task<NoContent> DeleteAsync(Guid id, CouponService service, CancellationToken cancellationToken)
    {
        await service.DeleteAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }
}
