namespace TelegramCrm.Application.Common;

/// <summary>
/// The only two ways a buyer phone can fail (v0.5.0), shared by the checkout validator, the address service and
/// <c>StorefrontService.PlaceOrderAsync</c>.
/// </summary>
/// <remarks>
/// <para>
/// The codes and messages live here — not as literals at each call site — because two independent gates can reject
/// the same request: the FluentValidation rule that runs at the HTTP boundary, and the service guard that runs on
/// paths that bypass it (idempotent replay, direct service calls, the address book). Whichever gate fires first, the
/// Mini App must receive one code and one message, keyed off <c>phone_required</c> / <c>invalid_phone</c>.
/// </para>
/// <para>
/// Both are HTTP 400 (see <c>ExceptionHandlingMiddleware.StatusFor</c>): the request is understood, the buyer's
/// input is unusable, and it is fixable by retyping the field — not a 422 business-rule failure.
/// </para>
/// </remarks>
public static class PhoneRules
{
    /// <summary>No phone was supplied at all (blank counts as absent).</summary>
    public const string RequiredCode = "phone_required";

    /// <summary>English fallback message; the Mini App localises the code per locale.</summary>
    public const string RequiredMessage = "A mobile phone number is required to place an order.";

    /// <summary>A phone was supplied but does not normalise to an Iranian mobile.</summary>
    public const string InvalidCode = "invalid_phone";

    /// <summary>English fallback message; the Mini App localises the code per locale.</summary>
    public const string InvalidMessage =
        "The phone number is not a valid Iranian mobile number (e.g. 09121234567).";
}
