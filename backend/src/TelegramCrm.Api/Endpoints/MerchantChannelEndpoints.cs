using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Idempotency;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Merchant channel inbox — linking, draft review and session close (v0.4.0-contract §4.4).
/// </summary>
/// <remarks>
/// Every route requires the <c>Merchant</c> policy and the tenant-scoped <c>channel.ingestion</c> flag; the
/// flag is an additional gate, never a replacement for authorization (ADR-0017 D8).
/// </remarks>
public static class MerchantChannelEndpoints
{
    public static IEndpointRouteBuilder MapMerchantChannelEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app
            .MapGroup("/api/v1/merchant/channel")
            .WithTags("Merchant Channel");

        group.MapPost("/connect", ConnectAsync)
            .WithName("ConnectChannel")
            .Produces<ChannelLinkDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapGet("/", GetStatusAsync)
            .WithName("GetChannelStatus")
            .Produces<ChannelStatusDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.MerchantMember);

        group.MapDelete("/link", UnlinkAsync)
            .WithName("UnlinkChannel")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapGet("/drafts", ListDraftsAsync)
            .WithName("ListChannelDrafts")
            .Produces<ChannelDraftListDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapGet("/drafts/{id:guid}", GetDraftAsync)
            .WithName("GetChannelDraft")
            .Produces<ChannelDraftDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPatch("/drafts/{id:guid}", PatchDraftAsync)
            .WithName("PatchChannelDraft")
            .Produces<ChannelDraftDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        // Static subpaths are declared before the parameterised ones above/below to avoid shadowing.
        group.MapPost("/drafts/merge", MergeAsync)
            .WithName("MergeChannelDrafts")
            .Produces<ChannelDraftDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPost("/drafts/complete", CompleteAsync)
            .WithName("CompleteChannelDrafts")
            .Produces<CompleteDraftsResult>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPost("/drafts/{id:guid}/discard", DiscardAsync)
            .WithName("DiscardChannelDraft")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPost("/session/end", EndSessionAsync)
            .WithName("EndChannelSession")
            .Produces<EndSessionResult>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapPost("/posts/publish", PublishPostAsync)
            .WithName("PublishChannelPost")
            .Produces<ChannelPublishQueuedDto>(StatusCodes.Status202Accepted)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        group.MapGet("/posts", GetPostAsync)
            .WithName("GetChannelPost")
            .Produces<ChannelPostStateDto?>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("channel.post"));

        return app;
    }

    private static async Task<IResult> ConnectAsync(
        ConnectChannelRequest request,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.ConnectAsync(request, cancellationToken));
    }

    private static async Task<IResult> GetStatusAsync(
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.GetStatusAsync(cancellationToken));
    }

    private static async Task<IResult> UnlinkAsync(
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        await service.UnlinkAsync(cancellationToken);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> ListDraftsAsync(
        ChannelDraftService service,
        FeatureFlagService features,
        string? status,
        string? cursor,
        int? limit,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.ListDraftsAsync(status, cursor, limit, cancellationToken));
    }

    private static async Task<IResult> GetDraftAsync(
        Guid id,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.GetDraftAsync(id, cancellationToken));
    }

    private static async Task<IResult> PatchDraftAsync(
        Guid id,
        PatchChannelDraftRequest request,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.PatchDraftAsync(id, request, cancellationToken));
    }

    private static async Task<IResult> MergeAsync(
        MergeDraftsRequest request,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.MergeAsync(request, cancellationToken));
    }

    private static async Task<IResult> CompleteAsync(
        CompleteDraftsRequest request,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.CompleteAsync(request, cancellationToken));
    }

    private static async Task<IResult> DiscardAsync(
        Guid id,
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        await service.DiscardAsync(id, cancellationToken);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> EndSessionAsync(
        ChannelDraftService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken);
        return TypedResults.Ok(await service.EndSessionAsync(cancellationToken));
    }

    /// <summary>
    /// Accepts a publish and queues it. The response is <c>202</c> because nothing has reached Telegram yet: the
    /// outbox worker delivers it, and the same <c>Idempotency-Key</c> replays the stored answer without a second row.
    /// </summary>
    private static async Task<IResult> PublishPostAsync(
        ChannelPublishRequest request,
        ChannelPublishService service,
        FeatureFlagService features,
        IdempotencyService idempotency,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelPublishing, cancellationToken);

        var key = httpContext.Request.Headers["Idempotency-Key"].ToString();
        var outcome = await idempotency
            .ExecuteAsync(
                IdempotencyService.ScopeChannelPublish,
                key,
                request,
                async ct => (StatusCodes.Status202Accepted, await service.PublishAsync(request.ProductId, key, ct).ConfigureAwait(false)),
                cancellationToken)
            .ConfigureAwait(false);

        if (outcome.Replay)
        {
            httpContext.Response.Headers["Idempotent-Replay"] = "true";
        }

        return TypedResults.Json(outcome.Body, statusCode: outcome.StatusCode);
    }

    private static async Task<IResult> GetPostAsync(
        Guid productId,
        ChannelPublishService service,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        await features.RequireEnabledAsync(FeatureFlagKeys.ChannelPublishing, cancellationToken);

        // "No post yet" is a JSON null body — an empty 200 would break response.json() on the client.
        var post = await service.GetPostAsync(productId, cancellationToken);
        return post is null
            ? TypedResults.Text("null", "application/json")
            : TypedResults.Ok(post);
    }
}
