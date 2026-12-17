using System.Text;
using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Merchant share surface (W5, ADR-0008 §5): server-rendered QR codes and the prepared channel post.
/// </summary>
/// <remarks>
/// <para>
/// All three routes are <c>RequireAuthorization("Merchant")</c>, i.e. an authenticated caller with a
/// <c>tenant_id</c> claim — no new TMA exemption, exactly like every other merchant group.
/// </para>
/// <para>
/// Route ordering: the static <c>/qr/shop.svg</c> is declared before the parameterized product routes so a future
/// <c>/{id}</c> cannot shadow it.
/// </para>
/// </remarks>
public static class MerchantShareEndpoints
{
    private const string _svgContentType = "image/svg+xml; charset=utf-8";

    /// <summary>
    /// Private, 5-minute cache: the payload only changes when the bot/Mini App configuration or the shop slug does,
    /// and the response is per-merchant, so it must never land in a shared cache.
    /// </summary>
    private const string _svgCacheControl = "private, max-age=300";

    public static IEndpointRouteBuilder MapMerchantShareEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant")
            .WithTags("Merchant.Share");

        group.MapGet("/qr/shop.svg", GetShopQrAsync)
            .WithName("Merchant_Share_ShopQr")
            .WithSummary("SVG QR code of the shop's Mini App link.")
            .Produces(StatusCodes.Status200OK, contentType: _svgContentType)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .RequireAuthorization(PermissionPolicies.MerchantMember);

        group.MapGet("/products/{id:guid}/qr.svg", GetProductQrAsync)
            .WithName("Merchant_Share_ProductQr")
            .WithSummary("SVG QR code of one product's Mini App link.")
            .Produces(StatusCodes.Status200OK, contentType: _svgContentType)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .RequireAuthorization(PermissionPolicies.For("products.read"));

        group.MapPost("/products/{id:guid}/channel-post", CreateChannelPostAsync)
            .WithName("Merchant_Share_ChannelPost")
            .WithSummary("Caption + prepared inline message for a Telegram channel post about one product.")
            .Produces<ChannelPostDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPost("/products/{id:guid}/channel-post/send", SendChannelPostAsync)
            .WithName("Merchant_Share_ChannelSend")
            .WithSummary("Publish a product post to the shop's configured Telegram channel.")
            .Produces<ChannelSendResultDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        return app;
    }

    private static async Task<FileContentHttpResult> GetShopQrAsync(
        MerchantShareService service,
        HttpResponse response,
        CancellationToken cancellationToken)
    {
        var qr = await service.BuildShopQrAsync(QrCodeSvg.DefaultSize, cancellationToken).ConfigureAwait(false);

        return WriteSvg(response, qr.Svg);
    }

    private static async Task<FileContentHttpResult> GetProductQrAsync(
        Guid id,
        MerchantShareService service,
        HttpResponse response,
        CancellationToken cancellationToken)
    {
        var qr = await service
            .BuildProductQrAsync(id, QrCodeSvg.DefaultSize, cancellationToken)
            .ConfigureAwait(false);

        return WriteSvg(response, qr.Svg);
    }

    private static async Task<Ok<ChannelPostDto>> CreateChannelPostAsync(
        Guid id,
        MerchantShareService service,
        CancellationToken cancellationToken)
    {
        var post = await service.BuildChannelPostAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(post);
    }

    private static async Task<Ok<ChannelSendResultDto>> SendChannelPostAsync(
        Guid id, MerchantShareService service, CancellationToken cancellationToken) =>
        TypedResults.Ok(await service.SendToChannelAsync(id, cancellationToken).ConfigureAwait(false));

    private static FileContentHttpResult WriteSvg(HttpResponse response, string svg)
    {
        // Written through the raw header collection: the typed CacheControl property re-serialises the parsed value
        // (e.g. "max-age=300, private"), and the contract fixes the exact directive order.
        response.Headers["Cache-Control"] = _svgCacheControl;
        response.Headers["Content-Disposition"] = "inline";

        return TypedResults.Bytes(Encoding.UTF8.GetBytes(svg), _svgContentType);
    }
}
