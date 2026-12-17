using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.Api.Endpoints;

/// <summary>Active shop profile and branding endpoints (logo &amp; default product image).</summary>
public static class MerchantShopEndpoints
{
    public static IEndpointRouteBuilder MapMerchantShopEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/shop")
            .WithTags("Merchant.Shop");

        group.MapGet("/", GetAsync)
            .WithName("Merchant_Shop_Get")
            .WithSummary("Get the active shop's profile and branding URLs.")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.MerchantMember);

        group.MapPatch("/", UpdateAsync)
            .WithName("Merchant_Shop_Update")
            .WithSummary("Update the active shop's name, default language, or currency.")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapPost("/prepared-share", PrepareShareAsync)
            .WithName("Merchant_Shop_PreparedShare")
            .WithSummary("Build a Telegram share card (logo + name + «ورود به فروشگاه») and return the public share URL.")
            .RequireRateLimiting(PreparedShareEndpoints.RateLimitPolicy)
            .Produces<ShopPreparedShareDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireAuthorization(PermissionPolicies.For("settings.write"));

        // Currency conversion (ADR-0002 §3.6–§3.7). Owner-only, enforced in the service so the
        // existing `Merchant` policy stays unchanged.
        group.MapPost("/currency-change-preview", PreviewCurrencyChangeAsync)
            .WithName("Merchant_Shop_CurrencyChangePreview")
            .WithSummary("Preview converting every product and shipping price into a new shop currency.")
            .Produces<CurrencyChangePreviewResponse>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapPost("/change-currency", ChangeCurrencyAsync)
            .WithName("Merchant_Shop_ChangeCurrency")
            .WithSummary("Convert every product and shipping price and switch the shop currency atomically.")
            .Produces<CurrencyChangeResultDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapPost("/logo", UploadLogoAsync)
            .WithName("Merchant_Shop_UploadLogo")
            .WithSummary("Upload or replace the shop's logo image (multipart/form-data, field 'file').")
            .DisableAntiforgery()
            .Accepts<IFormFile>("multipart/form-data")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status415UnsupportedMediaType)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("settings.write"));

        group.MapDelete("/logo", DeleteLogoAsync)
            .WithName("Merchant_Shop_DeleteLogo")
            .WithSummary("Remove the shop's custom logo image.")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("settings.write"));

        group.MapPost("/default-product-image", UploadDefaultProductImageAsync)
            .WithName("Merchant_Shop_UploadDefaultProductImage")
            .WithSummary("Upload or replace the default placeholder image used when a product has no images.")
            .DisableAntiforgery()
            .Accepts<IFormFile>("multipart/form-data")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status415UnsupportedMediaType)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("settings.write"));

        group.MapDelete("/default-product-image", DeleteDefaultProductImageAsync)
            .WithName("Merchant_Shop_DeleteDefaultProductImage")
            .WithSummary("Remove the shop's default product placeholder image.")
            .Produces<MerchantShopDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("settings.write"));

        return app;
    }

    private static async Task<Ok<ShopPreparedShareDto>> PrepareShareAsync(
        MerchantShopShareService service,
        HttpContext httpContext,
        IConfiguration configuration,
        CancellationToken cancellationToken)
    {
        var publicBaseUrl = Infrastructure.PublicBaseUrlResolver.Resolve(httpContext, configuration);
        var result = await service.PrepareAsync(publicBaseUrl, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<MerchantShopDto>> GetAsync(
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        var shop = await service.GetAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(shop);
    }

    private static async Task<Results<Ok<MerchantShopDto>, ValidationProblem>> UpdateAsync(
        UpdateMerchantShopRequest request,
        UpdateMerchantShopRequestValidator validator,
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        var problem = await Validation.CheckAsync(validator, request, cancellationToken).ConfigureAwait(false);
        if (problem is not null)
        {
            return problem;
        }

        var updated = await service.UpdateAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(updated);
    }

    private static async Task<Ok<CurrencyChangePreviewResponse>> PreviewCurrencyChangeAsync(
        CurrencyChangePreviewRequest request,
        CurrencyChangeService service,
        CancellationToken cancellationToken)
    {
        var preview = await service.PreviewAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(preview);
    }

    private static async Task<Ok<CurrencyChangeResultDto>> ChangeCurrencyAsync(
        CurrencyChangeRequest request,
        CurrencyChangeService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ChangeAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }

    private static async Task<Ok<MerchantShopDto>> UploadLogoAsync(
        IFormFile file,
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        await using var stream = file.OpenReadStream();
        var shop = await service
            .UploadLogoAsync(file.ContentType, file.Length, stream, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(shop);
    }

    private static async Task<Ok<MerchantShopDto>> DeleteLogoAsync(
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        var shop = await service.DeleteLogoAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(shop);
    }

    private static async Task<Ok<MerchantShopDto>> UploadDefaultProductImageAsync(
        IFormFile file,
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        await using var stream = file.OpenReadStream();
        var shop = await service
            .UploadDefaultProductImageAsync(file.ContentType, file.Length, stream, cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(shop);
    }

    private static async Task<Ok<MerchantShopDto>> DeleteDefaultProductImageAsync(
        MerchantShopService service,
        CancellationToken cancellationToken)
    {
        var shop = await service.DeleteDefaultProductImageAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(shop);
    }
}
