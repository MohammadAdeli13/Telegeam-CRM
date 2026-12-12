namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// The buyer phone every checkout body must carry since v0.5.0: <c>PlaceOrderRequest.Phone</c> is mandatory on all
/// three payment methods, so any test that places an order needs one rather than rediscovering the rule.
/// </summary>
public static class StorefrontOrderTestData
{
    /// <summary>A shape a buyer realistically types (national trunk prefix, no country code).</summary>
    public const string BuyerPhone = "09121234567";

    /// <summary>What the API stores for <see cref="BuyerPhone"/>.</summary>
    public const string CanonicalBuyerPhone = "+989121234567";

    /// <summary>A distinct second buyer phone, for acceptance tests that need two different recipients.</summary>
    public const string OtherBuyerPhone = "09359876543";
}
