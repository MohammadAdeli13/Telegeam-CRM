using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Primitives;
using TelegramCrm.Application.Taxonomy;
using TelegramCrm.Infrastructure.Taxonomy;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Read-only global product taxonomy endpoints (v0.10.0 contract §4.1). The taxonomy tables are
/// non-tenant reference data, so every route authenticates with the existing JWT
/// (<c>RequireAuthorization()</c>, no staff permission policy, no tenant header) and serves a
/// dataset-versioned strong ETag derived from the applied <c>GlobalTaxonomySeeds</c> row.
/// </summary>
public static class GlobalTaxonomyEndpoints
{
    private const string _cacheControlValue = "private, max-age=300";
    private const string _noStoreValue = "no-store";

    public static IEndpointRouteBuilder MapGlobalTaxonomyEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/taxonomy")
            .WithTags("Taxonomy")
            .RequireAuthorization();

        group.MapGet("/tree", GetTreeAsync)
            .WithName("GetGlobalTaxonomyTree")
            .Produces<IReadOnlyList<TaxonomyTreeNodeDto>>(StatusCodes.Status200OK)
            .Produces(StatusCodes.Status304NotModified)
            .ProducesProblem(StatusCodes.Status401Unauthorized);

        group.MapGet("/categories/{key}/children", GetChildrenAsync)
            .WithName("GetGlobalTaxonomyChildren")
            .Produces<IReadOnlyList<TaxonomyChildDto>>(StatusCodes.Status200OK)
            .Produces(StatusCodes.Status304NotModified)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/leaves", SearchLeavesAsync)
            .WithName("SearchGlobalTaxonomyLeaves")
            .Produces<IReadOnlyList<LeafSearchItemDto>>(StatusCodes.Status200OK)
            .Produces(StatusCodes.Status304NotModified)
            .ProducesProblem(StatusCodes.Status401Unauthorized);

        // Depth-3 leaf detail only: a non-leaf or unknown slug answers 404 taxonomy_not_found.
        group.MapGet("/leaves/{slug}", GetLeafAsync)
            .WithName("GetGlobalTaxonomyLeaf")
            .Produces<LeafDetailDto>(StatusCodes.Status200OK)
            .Produces(StatusCodes.Status304NotModified)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound);

        return app;
    }

    private static async Task<IResult> GetTreeAsync(
        HttpContext httpContext,
        GlobalTaxonomyService service,
        CancellationToken cancellationToken)
    {
        var notModified = await NegotiateCacheAsync(httpContext, service, cancellationToken).ConfigureAwait(false);
        if (notModified is not null)
        {
            return notModified;
        }

        var tree = await service.GetTreeAsync(cancellationToken).ConfigureAwait(false);
        return Results.Ok(tree);
    }

    private static async Task<IResult> GetChildrenAsync(
        HttpContext httpContext,
        string key,
        GlobalTaxonomyService service,
        CancellationToken cancellationToken)
    {
        var children = await service.GetChildrenAsync(key, cancellationToken).ConfigureAwait(false);

        var notModified = await NegotiateCacheAsync(httpContext, service, cancellationToken).ConfigureAwait(false);
        if (notModified is not null)
        {
            return notModified;
        }

        return Results.Ok(children);
    }

    private static async Task<IResult> SearchLeavesAsync(
        HttpContext httpContext,
        [FromQuery] string? search,
        GlobalTaxonomyService service,
        CancellationToken cancellationToken)
    {
        var notModified = await NegotiateCacheAsync(httpContext, service, cancellationToken).ConfigureAwait(false);
        if (notModified is not null)
        {
            return notModified;
        }

        var leaves = await service.SearchLeavesAsync(search, cancellationToken).ConfigureAwait(false);
        return Results.Ok(leaves);
    }

    private static async Task<IResult> GetLeafAsync(
        HttpContext httpContext,
        string slug,
        GlobalTaxonomyService service,
        CancellationToken cancellationToken)
    {
        var leaf = await service.GetLeafAsync(slug, cancellationToken).ConfigureAwait(false);

        var notModified = await NegotiateCacheAsync(httpContext, service, cancellationToken).ConfigureAwait(false);
        if (notModified is not null)
        {
            return notModified;
        }

        return Results.Ok(leaf);
    }

    /// <summary>
    /// Applies the dataset-identity cache headers shared by all four routes and answers
    /// <c>304 Not Modified</c> (empty body) when <c>If-None-Match</c> matches the current strong
    /// ETag. Returns <c>null</c> when the handler should load and return the body. When the seed
    /// identity row is missing (it is written before the host serves traffic, so this is purely
    /// defensive) the response falls back to <c>Cache-Control: no-store</c> with no ETag.
    /// </summary>
    private static async Task<IResult?> NegotiateCacheAsync(
        HttpContext httpContext,
        GlobalTaxonomyService service,
        CancellationToken cancellationToken)
    {
        var identity = await service.GetDatasetIdentityAsync(cancellationToken).ConfigureAwait(false);
        if (identity is null)
        {
            httpContext.Response.Headers.CacheControl = _noStoreValue;
            return null;
        }

        httpContext.Response.Headers.ETag = identity.ETag;
        httpContext.Response.Headers.CacheControl = _cacheControlValue;

        if (IfNoneMatchMatches(httpContext.Request.Headers.IfNoneMatch, identity.ETag))
        {
            return Results.StatusCode(StatusCodes.Status304NotModified);
        }

        return null;
    }

    /// <summary>
    /// RFC 9110 weak comparison for <c>If-None-Match</c>: comma-separated list, optional <c>W/</c>
    /// prefix on a candidate, or <c>*</c> matching any existing representation.
    /// </summary>
    private static bool IfNoneMatchMatches(StringValues headerValues, string etag)
    {
        foreach (var headerValue in headerValues)
        {
            if (string.IsNullOrWhiteSpace(headerValue))
            {
                continue;
            }

            foreach (var rawTag in headerValue.Split(','))
            {
                var candidate = rawTag.Trim();
                if (candidate.Length == 0)
                {
                    continue;
                }

                if (string.Equals(candidate, "*", StringComparison.Ordinal))
                {
                    return true;
                }

                if (candidate.StartsWith("W/", StringComparison.OrdinalIgnoreCase))
                {
                    candidate = candidate[2..].Trim();
                }

                if (string.Equals(candidate, etag, StringComparison.Ordinal))
                {
                    return true;
                }
            }
        }

        return false;
    }
}
