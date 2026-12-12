using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Features;

/// <summary>
/// Deployment-level master switch for every tenant feature flag (configuration section <c>Features</c>).
/// </summary>
/// <remarks>
/// The kill switch is deliberately not persisted per tenant: when <see cref="Enabled"/> is <c>false</c> every
/// flag reads <c>false</c> for every shop, whatever the rows say, so an operator can turn an incident-prone
/// feature off without writing to customer data.
/// </remarks>
public sealed class FeaturesOptions
{
    /// <summary>Configuration key name of the kill switch.</summary>
    public const string SectionName = "Features";

    /// <summary>When <c>false</c> every feature flag reads <c>false</c>. Defaults to <c>true</c>.</summary>
    public bool Enabled { get; init; } = true;
}

/// <summary>
/// Resolves the current tenant's feature flags and is the single place that enforces them
/// (v0.4.0-contract §2.1).
/// </summary>
/// <remarks>
/// <para>
/// The <c>Tenants.FeatureFlags</c> row is the source of truth. A client header never enables anything: the
/// only writes go through <see cref="UpdateAsync"/> behind the owner-only features endpoint.
/// </para>
/// <para>
/// The resolved map is cached for the lifetime of the scope (one HTTP request), which is exactly the window in
/// which the DB row cannot legitimately change under our feet.
/// </para>
/// </remarks>
public sealed class FeatureFlagService
{
    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly FeaturesOptions _options;
    private TenantFeatureFlags? _stored;

    public FeatureFlagService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IClock clock,
        FeaturesOptions options)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
        _clock = clock;
        _options = options;
    }

    /// <summary>True when the deployment kill switch allows any flag to read <c>true</c>.</summary>
    public bool MasterEnabled => _options.Enabled;

    /// <summary>
    /// The flags as the API reports and enforces them: the stored row, with the kill switch applied.
    /// </summary>
    public async Task<TenantFeatureFlags> GetEffectiveAsync(CancellationToken cancellationToken = default)
    {
        if (!MasterEnabled)
        {
            return TenantFeatureFlags.None;
        }

        return await GetStoredAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>True when <paramref name="key"/> is enabled for the current tenant and the kill switch allows it.</summary>
    public async Task<bool> IsEnabledAsync(string key, CancellationToken cancellationToken = default) =>
        MasterEnabled && (await GetStoredAsync(cancellationToken).ConfigureAwait(false)).IsEnabled(key);

    /// <summary>
    /// True when <paramref name="key"/> is enabled for <paramref name="tenantId"/> specifically.
    /// </summary>
    /// <remarks>
    /// Background consumers (outbox finalisation, the expiry sweeper) handle rows of many shops in one scope and
    /// have no tenant principal, so they cannot use <see cref="IsEnabledAsync"/>. The row is read explicitly and is
    /// deliberately not cached: every call targets a different tenant.
    /// </remarks>
    public async Task<bool> IsEnabledForTenantAsync(
        Guid tenantId,
        string key,
        CancellationToken cancellationToken = default)
    {
        if (!MasterEnabled)
        {
            return false;
        }

        var json = await _db.Tenants
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.FeatureFlags)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        return TenantFeatureFlags.FromJson(json).IsEnabled(key);
    }

    /// <summary>Throws <c>403 feature_disabled</c> unless <paramref name="key"/> is enabled.</summary>
    /// <exception cref="DomainException"><c>feature_disabled</c> when the flag is off.</exception>
    public async Task RequireEnabledAsync(string key, CancellationToken cancellationToken = default)
    {
        if (!await IsEnabledAsync(key, cancellationToken).ConfigureAwait(false))
        {
            throw FeatureDisabled(key);
        }
    }

    /// <summary>
    /// Throws <c>403 feature_disabled</c> unless at least one of <paramref name="keys"/> is enabled. Used where a
    /// capability is reachable from two lanes (e.g. tracking edits belong to both tracking import and Quick Table).
    /// </summary>
    /// <exception cref="DomainException"><c>feature_disabled</c> when every listed flag is off.</exception>
    public async Task RequireAnyEnabledAsync(
        IReadOnlyList<string> keys,
        CancellationToken cancellationToken = default)
    {
        foreach (var key in keys)
        {
            if (await IsEnabledAsync(key, cancellationToken).ConfigureAwait(false))
            {
                return;
            }
        }

        throw FeatureDisabled(string.Join(" / ", keys));
    }

    /// <summary>
    /// Applies a partial flag update for the current tenant and returns the resulting effective map.
    /// </summary>
    /// <exception cref="DomainException">
    /// <c>403 forbidden_role</c> when the caller is not the owner, <c>400 feature_unknown</c> for an unknown key,
    /// <c>400 feature_dependency_unmet</c> when the resulting map has an unreachable combination.
    /// </exception>
    public async Task<TenantFeatureFlags> UpdateAsync(
        IReadOnlyDictionary<string, bool> changes,
        CancellationToken cancellationToken = default)
    {
        RequireOwner();

        var next = await GetStoredAsync(cancellationToken).ConfigureAwait(false);

        foreach (var (rawKey, enabled) in changes)
        {
            var key = rawKey?.Trim() ?? string.Empty;
            if (!TenantFeatureFlags.IsKnownKey(key))
            {
                throw new DomainException(
                    "feature_unknown",
                    $"Unknown feature flag '{rawKey}'.",
                    new Dictionary<string, object?> { ["flag"] = rawKey });
            }

            next = next.With(key, enabled);
        }

        // Validate the *resulting* map, not just the changed keys: turning a dependency off while its dependants
        // are on is just as unreachable as switching the dependant on first.
        foreach (var (key, dependencies) in TenantFeatureFlags.Dependencies)
        {
            if (!next.IsEnabled(key))
            {
                continue;
            }

            foreach (var required in dependencies.Requires)
            {
                if (!next.IsEnabled(required))
                {
                    throw new DomainException(
                        "feature_dependency_unmet",
                        $"Feature '{key}' requires '{required}' to be enabled.",
                        new Dictionary<string, object?>
                        {
                            ["flag"] = key,
                            ["requires"] = required,
                        });
                }
            }
        }

        var tenantId = RequireTenantId();
        var now = _clock.UtcNow;
        var tenant = await _db.Tenants
            .FirstOrDefaultAsync(t => t.Id == tenantId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("tenant_not_found", "The current shop no longer exists.");

        tenant.FeatureFlags = next.ToJson();
        tenant.UpdatedAt = now;
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        _stored = next;
        return await GetEffectiveAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task<TenantFeatureFlags> GetStoredAsync(CancellationToken cancellationToken)
    {
        if (_stored is not null)
        {
            return _stored;
        }

        var tenantId = RequireTenantId();
        var json = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.FeatureFlags)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        _stored = TenantFeatureFlags.FromJson(json);
        return _stored;
    }

    private Guid RequireTenantId() =>
        _tenantContext.TenantId
        ?? throw new UnauthorizedAccessException("The merchant token carries no shop.");

    private void RequireOwner()
    {
        if (!string.Equals(_currentUser.Role, MemberRole.MerchantOwner.ToString(), StringComparison.Ordinal))
        {
            throw new DomainException(
                "forbidden_role",
                "Changing shop feature flags requires the MerchantOwner role.",
                new Dictionary<string, object?> { ["requiredRole"] = MemberRole.MerchantOwner.ToString() });
        }
    }

    private static DomainException FeatureDisabled(string key) =>
        new(
            "feature_disabled",
            $"Feature '{key}' is not enabled for this shop.",
            new Dictionary<string, object?> { ["feature"] = key });
}
