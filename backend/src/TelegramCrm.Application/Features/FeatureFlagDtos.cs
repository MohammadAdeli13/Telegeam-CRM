namespace TelegramCrm.Application.Features;

/// <summary>Response of <c>GET /api/v1/merchant/features</c> (v0.4.0-contract §2.1).</summary>
/// <param name="Flags">Every known flag key with its effective value for the current shop.</param>
public sealed record FeatureFlagsDto(IReadOnlyDictionary<string, bool> Flags);

/// <summary>Request body of <c>PUT /api/v1/merchant/features</c> (v0.4.0-contract §2.1).</summary>
/// <remarks>
/// A partial map: only the keys present are changed. An empty or absent map is a no-op that still returns the
/// current effective flags, which makes the endpoint safe to use as a «read after write» probe.
/// </remarks>
/// <param name="Flags">Flag key to desired value.</param>
public sealed record UpdateFeatureFlagsRequest(IReadOnlyDictionary<string, bool>? Flags = null);
