using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Idempotency;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Merchant broadcast campaigns (v0.6.0-contract §8.3, routes 22–27).
/// </summary>
/// <remarks>
/// <para>
/// Preview and test-send exist because a broadcast is irreversible: the merchant sees how many buyers the audience
/// reaches, and receives the exact message in their own chat, <em>before</em> thousands of them do.
/// </para>
/// <para>
/// Create is <c>201</c> with the campaign in <c>Queued</c>: nothing has been sent yet — the dispatch worker owns that — but
/// a resource now exists, so <c>201</c> plus a replayable stored body is the honest answer.
/// </para>
/// </remarks>
public static class MerchantCampaignEndpoints
{
    public static IEndpointRouteBuilder MapMerchantCampaignEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app
            .MapGroup("/api/v1/merchant/campaigns")
            .WithTags("Merchant.Campaigns");

        // Static subpaths first: «/preview» and «/test-send» must never be shadowed by a future «/{id}» route.
        group.MapPost("/preview", PreviewAsync)
            .WithName("Merchant_Campaigns_Preview")
            .WithSummary("Count the audience and report the shop's remaining daily campaign quota.")
            .Produces<CampaignPreviewDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        group.MapPost("/test-send", TestSendAsync)
            .WithName("Merchant_Campaigns_TestSend")
            .WithSummary("Send the campaign message to the merchant's own chat. Consumes no daily quota.")
            .Produces(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        group.MapPost("/", CreateAsync)
            .WithName("Merchant_Campaigns_Create")
            .WithSummary("Queue a broadcast. Requires Idempotency-Key.")
            .Produces<CampaignDto>(StatusCodes.Status201Created)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        group.MapGet("/", ListAsync)
            .WithName("Merchant_Campaigns_List")
            .WithSummary("List the shop's campaigns, newest first.")
            .Produces<CampaignPageDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        group.MapGet("/{id:guid}", GetAsync)
            .WithName("Merchant_Campaigns_Get")
            .WithSummary("One campaign with its live per-recipient progress.")
            .Produces<CampaignDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        group.MapPost("/{id:guid}/cancel", CancelAsync)
            .WithName("Merchant_Campaigns_Cancel")
            .WithSummary("Stop a queued or sending campaign; every pending recipient is cancelled atomically.")
            .Produces<CampaignDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.For("campaigns.manage"));

        return app;
    }

    private static async Task<IResult> PreviewAsync(
        CampaignAudienceRequest? request,
        CampaignService service,
        CancellationToken cancellationToken)
    {
        var preview = await service.PreviewAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(preview);
    }

    private static Task<IResult> TestSendAsync(
        CampaignDraftRequest request,
        CampaignService service,
        CancellationToken cancellationToken)
    {
        return TranslateAsync(async () =>
        {
            await service.TestSendAsync(request, cancellationToken).ConfigureAwait(false);
            return TypedResults.Ok(new { sent = true });
        });
    }

    private static Task<IResult> CreateAsync(
        CampaignDraftRequest request,
        CampaignService service,
        IdempotencyService idempotency,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        return TranslateAsync(async () =>
        {
            var outcome = await idempotency
                .ExecuteAsync(
                    IdempotencyService.ScopeCampaignsCreate,
                    httpContext.Request.Headers["Idempotency-Key"].ToString(),
                    request,
                    async inner => (StatusCodes.Status201Created, await service.CreateAsync(request, inner).ConfigureAwait(false)),
                    cancellationToken)
                .ConfigureAwait(false);

            if (outcome.Replay)
            {
                httpContext.Response.Headers["Idempotent-Replay"] = "true";
            }

            return TypedResults.Json(outcome.Body, statusCode: outcome.StatusCode);
        });
    }

    private static async Task<IResult> ListAsync(
        CampaignService service,
        CancellationToken cancellationToken,
        int page = 1,
        int pageSize = 20)
    {
        var campaigns = await service.ListAsync(page, pageSize, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(campaigns);
    }

    private static async Task<IResult> GetAsync(
        Guid id,
        CampaignService service,
        CancellationToken cancellationToken)
    {
        var campaign = await service.GetAsync(id, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(campaign);
    }

    private static Task<IResult> CancelAsync(
        Guid id,
        CampaignService service,
        CancellationToken cancellationToken) =>
        TranslateAsync(async () =>
        {
            var campaign = await service.CancelAsync(id, cancellationToken).ConfigureAwait(false);
            return TypedResults.Ok(campaign);
        });

    /// <summary>
    /// Turns the two campaign codes the shared middleware still maps to <c>422</c> into their contract statuses
    /// (<c>429 campaign_rate_limited</c>, <c>409 campaign_not_cancellable</c>).
    /// </summary>
    /// <remarks>
    /// <c>ExceptionHandlingMiddleware</c> is owned by the orchestrator; until <c>campaign_rate_limited</c> is added to its
    /// 429 list and <c>campaign_not_cancellable</c> to its 409 list, returning the correct status here is the only way to
    /// keep the API contract honest. Delete this shim once the middleware owns both codes.
    /// </remarks>
    private static async Task<IResult> TranslateAsync(Func<Task<IResult>> action)
    {
        try
        {
            return await action().ConfigureAwait(false);
        }
        catch (DomainException exception) when (exception.Code is "campaign_rate_limited" or "campaign_not_cancellable")
        {
            var status = exception.Code == "campaign_rate_limited"
                ? StatusCodes.Status429TooManyRequests
                : StatusCodes.Status409Conflict;

            var extensions = new Dictionary<string, object?>(exception.Details) { ["code"] = exception.Code };

            return TypedResults.Problem(
                detail: exception.Message,
                statusCode: status,
                title: status == StatusCodes.Status429TooManyRequests
                    ? "Campaign quota exceeded."
                    : "Campaign is not cancellable.",
                extensions: extensions);
        }
    }
}
