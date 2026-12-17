using Microsoft.AspNetCore.Authorization;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// Startup assertion of v0.8.0 contract §2.4 step 5 and §4.1: every mapped merchant route must carry a
/// <see cref="PermissionRequirement"/>-backed policy. A merchant route that forgets to opt in is a host-startup
/// failure, not a quietly unprotected route — which is what makes denial-by-default real rather than aspirational.
/// </summary>
/// <remarks>
/// <para>
/// What counts as sufficient metadata is deliberately narrow: the endpoint's <see cref="IAuthorizeData"/> policy name
/// must be one of <see cref="PermissionPolicies.All"/> (the only names <c>AuthenticationSetup</c> registers with a
/// <see cref="PermissionRequirement"/>). The legacy bare <c>"Merchant"</c> policy is therefore <em>insufficient</em>,
/// not a pass: re-adding <c>.RequireAuthorization("Merchant")</c> to a new endpoint fails startup instead of shipping
/// the pre-v0.8.0 claim-only check.
/// </para>
/// <para>
/// Scope is the merchant surface <c>/api/v1/merchant…</c> and not its plural neighbour: the boundary is the next
/// character after the prefix, so <c>/api/v1/merchants/</c> (the two tenant-less §1.3 routes, bearer-auth only by
/// design) is excluded, as is any future <c>/api/v1/merchant-something</c> path.
/// </para>
/// <para>
/// This runs unconditionally in every environment from <c>Program.cs</c>, after the last <c>Map…</c> call and before
/// <c>app.Run()</c>/the OpenAPI export. It reads endpoint metadata only — no database, no network, no DI scope.
/// </para>
/// </remarks>
internal static class MerchantPermissionMetadataAssertion
{
    /// <summary>The merchant route prefix; a trailing segment boundary is required (§1.3 exemption for the plural).</summary>
    private const string _merchantRoot = "/api/v1/merchant";

    /// <summary>
    /// Verifies every endpoint reachable from <paramref name="sources"/>. Pass all registered
    /// <see cref="EndpointDataSource"/>s: the DI-resolved composite plus, if any, the individual sources, because an
    /// assertion that silently inspected only part of the route table would pass vacuously.
    /// </summary>
    /// <exception cref="InvalidOperationException">
    /// A merchant route carries no permission requirement, or no merchant route was observed at all.
    /// </exception>
    public static void Verify(params IEnumerable<EndpointDataSource> sources)
    {
        ArgumentNullException.ThrowIfNull(sources);

        var seen = new HashSet<Endpoint>(ReferenceEqualityComparer.Instance);
        var knownPolicies = PermissionPolicies.All.ToHashSet(StringComparer.Ordinal);
        var merchantRoutes = 0;
        var violations = new List<string>();

        foreach (var source in sources)
        {
            if (source is null)
            {
                continue;
            }

            foreach (var endpoint in source.Endpoints)
            {
                if (!seen.Add(endpoint) || endpoint is not RouteEndpoint route)
                {
                    continue;
                }

                var pattern = NormalizePattern(route.RoutePattern.RawText);
                if (!IsMerchantRoute(pattern))
                {
                    continue;
                }

                merchantRoutes++;

                if (!CarriesPermissionRequirement(endpoint, knownPolicies))
                {
                    violations.Add($"{Describe(endpoint, pattern)} [policies: {DescribePolicies(endpoint)}]");
                }
            }
        }

        if (merchantRoutes == 0)
        {
            // Vacuous pass guard: the host maps the merchant surface unconditionally, so observing none means the
            // wrong endpoint source was handed in — which must be a loud failure, never a green build.
            throw new InvalidOperationException(
                "MerchantPermissionMetadataAssertion observed no /api/v1/merchant* route. The assertion received "
                + $"{seen.Count} endpoint(s) from {sources.Count()} source(s); the endpoint sources are not the ones "
                + "the host actually maps, so the §2.4 step 5 check would have passed vacuously.");
        }

        if (violations.Count > 0)
        {
            throw new InvalidOperationException(
                $"v0.8.0 contract §2.4 step 5 violated: {violations.Count} merchant route(s) carry no "
                + "PermissionRequirement-backed policy. Every /api/v1/merchant* route must call "
                + ".RequireAuthorization(PermissionPolicies.For(code)) / .OwnerOnly / .MerchantMember; the bare "
                + "\"Merchant\" policy is insufficient metadata. Offending routes: "
                + string.Join(" | ", violations));
        }
    }

    /// <summary>True when a policy name the layer registers with a <see cref="PermissionRequirement"/> is present.</summary>
    private static bool CarriesPermissionRequirement(Endpoint endpoint, HashSet<string> knownPolicies)
    {
        foreach (var data in endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>())
        {
            if (data.Policy is { Length: > 0 } policy && knownPolicies.Contains(policy))
            {
                return true;
            }
        }

        // Belt: a future conventions builder may attach the requirement object directly instead of a policy name.
        foreach (var requirement in endpoint.Metadata.GetOrderedMetadata<IAuthorizationRequirement>())
        {
            if (requirement is PermissionRequirement)
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>Segment-boundary prefix test: <c>/api/v1/merchant</c> or <c>/api/v1/merchant/…</c>, never <c>/merchants</c>.</summary>
    private static bool IsMerchantRoute(string pattern)
    {
        if (!pattern.StartsWith(_merchantRoot, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return pattern.Length == _merchantRoot.Length || pattern[_merchantRoot.Length] == '/';
    }

    /// <summary>Route patterns are absolute in this host; normalize a missing or doubled leading slash defensively.</summary>
    private static string NormalizePattern(string? rawText)
    {
        var pattern = rawText ?? string.Empty;
        return pattern.StartsWith('/') ? pattern : string.Concat("/", pattern);
    }

    /// <summary>The verb(s) and pattern of a violating route, the two things a reviewer needs to find it.</summary>
    private static string Describe(Endpoint endpoint, string pattern)
    {
        var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
        var verb = methods is { Count: > 0 } ? string.Join("/", methods) : "ANY";
        return $"{verb} {pattern}";
    }

    /// <summary>The authorization metadata actually present, so the exception names what is wrong, not just that it is.</summary>
    private static string DescribePolicies(Endpoint endpoint)
    {
        var policies = endpoint.Metadata
            .GetOrderedMetadata<IAuthorizeData>()
            .Select(data => string.IsNullOrEmpty(data.Policy) ? "(bare RequireAuthorization)" : data.Policy!)
            .ToArray();

        return policies.Length == 0 ? "none" : string.Join(", ", policies);
    }
}
