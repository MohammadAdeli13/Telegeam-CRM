using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Buyer wishlist and back-in-stock endpoints (v0.6.0-contract §8.1, routes 1–9).
/// </summary>
/// <remarks>
/// The heart is the most frequently pressed control in the Mini App and it is pressed optimistically, so every
/// save is idempotent: «already saved» answers <c>200</c> with the same body, «already removed» answers <c>204</c>.
/// All routes are bearer-authenticated; the anonymous shop payload stays untouched and the header hydration
/// lives in <c>/favorites/summary</c>.
/// </remarks>
public static class WishlistEndpoints
{
    public static IEndpointRouteBuilder MapWishlistEndpoints(this IEndpointRouteBuilder app)
    {
        var shop = app.MapGroup("/api/v1/storefront/{shopSlug}")
            .WithTags("Storefront")
            .AddEndpointFilter<StorefrontTenantFilter>();

        shop.MapGet("/favorites/products", ListFavoriteProductsAsync)
            .WithName("Storefront_Favorites_Products_List")
            .WithSummary("List the customer's favourite products of this shop as catalogue cards.")
            .RequireAuthorization()
            .Produces<StorefrontFavoriteProductsDto>(StatusCodes.Status200OK);

        shop.MapPost("/favorites/products/{productId}", AddFavoriteProductAsync)
            .WithName("Storefront_Favorites_AddProduct")
            .WithSummary("Add a product to the wishlist. Idempotent.")
            .RequireAuthorization()
            .Produces<FavoriteStateDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        shop.MapDelete("/favorites/products/{productId}", RemoveFavoriteProductAsync)
            .WithName("Storefront_Favorites_RemoveProduct")
            .WithSummary("Remove a product from the wishlist. Idempotent.")
            .RequireAuthorization()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);

        shop.MapGet("/favorites/summary", GetFavoritesSummaryAsync)
            .WithName("Storefront_Favorites_Summary")
            .WithSummary("Whether this shop is saved plus how many of its products the customer has hearted.")
            .RequireAuthorization()
            .Produces<StorefrontFavoritesSummaryDto>(StatusCodes.Status200OK);

        shop.MapPost("/favorite", SaveShopAsync)
            .WithName("Storefront_Favorites_SaveShop")
            .WithSummary("Save this shop to the customer's shops. Idempotent.")
            .RequireAuthorization()
            .Produces<FavoriteStateDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        shop.MapDelete("/favorite", UnsaveShopAsync)
            .WithName("Storefront_Favorites_UnsaveShop")
            .WithSummary("Remove this shop from the customer's shops. Idempotent.")
            .RequireAuthorization()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // `productId` accepts the GUID or the 22-character Mini App short id, the same token contract as the PDP.
        shop.MapGet("/products/{productId}/back-in-stock", GetBackInStockAsync)
            .WithName("Storefront_BackInStock_Get")
            .WithSummary("Whether the customer is waiting for this product to be restocked.")
            .RequireAuthorization()
            .Produces<BackInStockStatusDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound);

        shop.MapPost("/products/{productId}/back-in-stock", SubscribeBackInStockAsync)
            .WithName("Storefront_BackInStock_Subscribe")
            .WithSummary("Ask to be notified when this out-of-stock product is restocked. Idempotent.")
            .RequireAuthorization()
            .Produces<BackInStockStatusDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

        shop.MapDelete("/products/{productId}/back-in-stock", UnsubscribeBackInStockAsync)
            .WithName("Storefront_BackInStock_Unsubscribe")
            .WithSummary("Stop waiting for this product. Idempotent.")
            .RequireAuthorization()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);

        // User-level rows, so this one is deliberately *not* under `{shopSlug}`: «my shops» spans tenants.
        var customer = app.MapGroup("/api/v1/customer")
            .WithTags("Customer")
            .RequireAuthorization();

        customer.MapGet("/favorite-shops", ListFavoriteShopsAsync)
            .WithName("Customer_FavoriteShops_List")
            .WithSummary("List the shops the customer saved, newest first.")
            .Produces<FavoriteShopListDto>(StatusCodes.Status200OK);

        return app;
    }

    private static async Task<Ok<StorefrontFavoriteProductsDto>> ListFavoriteProductsAsync(
        string shopSlug,
        FavoritesService service,
        CancellationToken cancellationToken,
        int page = 1,
        int pageSize = 20)
    {
        _ = shopSlug;
        var favorites = await service
            .ListFavoriteProductsAsync(page, pageSize, cancellationToken)
            .ConfigureAwait(false);
        return TypedResults.Ok(favorites);
    }

    private static async Task<Ok<FavoriteStateDto>> AddFavoriteProductAsync(
        string shopSlug,
        string productId,
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var state = await service.AddFavoriteProductAsync(productId, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(state);
    }

    private static async Task<NoContent> RemoveFavoriteProductAsync(
        string shopSlug,
        string productId,
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        await service.RemoveFavoriteProductAsync(productId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<StorefrontFavoritesSummaryDto>> GetFavoritesSummaryAsync(
        string shopSlug,
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var summary = await service.GetSummaryAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(summary);
    }

    private static async Task<Ok<FavoriteStateDto>> SaveShopAsync(
        string shopSlug,
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var state = await service.SaveShopAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(state);
    }

    private static async Task<NoContent> UnsaveShopAsync(
        string shopSlug,
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        await service.UnsaveShopAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<FavoriteShopListDto>> ListFavoriteShopsAsync(
        FavoritesService service,
        CancellationToken cancellationToken)
    {
        var shops = await service.ListFavoriteShopsAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(shops);
    }

    private static async Task<Ok<BackInStockStatusDto>> GetBackInStockAsync(
        string shopSlug,
        string productId,
        Guid? variantId,
        BackInStockService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var status = await service.GetStatusAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(status);
    }

    private static async Task<Ok<BackInStockStatusDto>> SubscribeBackInStockAsync(
        string shopSlug,
        string productId,
        Guid? variantId,
        BackInStockService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var status = await service.SubscribeAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(status);
    }

    private static async Task<NoContent> UnsubscribeBackInStockAsync(
        string shopSlug,
        string productId,
        Guid? variantId,
        BackInStockService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        await service.UnsubscribeAsync(productId, variantId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }
}
