using FluentValidation;
using FluentValidation.Results;
using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Bridges FluentValidation to the RFC 7807 <c>validation_failed</c> response
/// (contract v1.2 §4): a 400 with a field → messages map.
/// </summary>
internal static class Validation
{
    /// <summary>Runs the validator; returns the problem to send, or <c>null</c> when valid.</summary>
    public static async Task<ValidationProblem?> CheckAsync<T>(
        IValidator<T> validator,
        T request,
        CancellationToken cancellationToken)
    {
        var result = await validator.ValidateAsync(request, cancellationToken).ConfigureAwait(false);
        // Released validation_failed stays 400. New template-only failures use their own 422
        // code and retain the field map; mixed failures keep the legacy validator contract.
        if (!result.IsValid)
        {
            if (result.Errors.All(error =>
                error.ErrorCode == TelegramCrm.Application.Common.CategorySpecificationTemplate.InvalidCode))
            {
                throw new TelegramCrm.Domain.Exceptions.DomainException(
                    TelegramCrm.Application.Common.CategorySpecificationTemplate.InvalidCode,
                    "The specification template is invalid.",
                    new Dictionary<string, object?> { ["errors"] = result.ToDictionary() });
            }

            // A coupon code containing whitespace is a 422 domain failure (v0.3.0-b5 §1.2),
            // not a 400 validation_failed, on create, update, preview and checkout alike. The
            // domain code WINS over unrelated field failures: a merchant who typed a space must
            // get the actionable whitespace message even if another field is also invalid.
            if (result.Errors.Any(error => error.ErrorCode == CouponRequestRules.CodeWhitespaceErrorCode))
            {
                throw new TelegramCrm.Domain.Exceptions.DomainException(
                    CouponRequestRules.CodeWhitespaceErrorCode,
                    CouponRequestRules.CodeWhitespaceMessage,
                    new Dictionary<string, object?> { ["errors"] = result.ToDictionary() });
            }

            // v0.5.0: a missing or non-Iranian buyer phone must reach the Mini App as `phone_required` /
            // `invalid_phone` (HTTP 400), exactly as StorefrontService guards it — the generic `validation_failed`
            // envelope would drop the code the Persian field copy keys off. Promoted only when the phone is the
            // *only* thing wrong, so a request that is also structurally invalid keeps the legacy envelope.
            if (result.Errors.All(error => error.ErrorCode is PhoneRules.RequiredCode or PhoneRules.InvalidCode))
            {
                var phoneCode = result.Errors.Any(error => error.ErrorCode == PhoneRules.InvalidCode)
                    ? PhoneRules.InvalidCode
                    : PhoneRules.RequiredCode;

                throw new TelegramCrm.Domain.Exceptions.DomainException(
                    phoneCode,
                    phoneCode == PhoneRules.InvalidCode ? PhoneRules.InvalidMessage : PhoneRules.RequiredMessage,
                    new Dictionary<string, object?> { ["errors"] = result.ToDictionary() });
            }
        }

        return result.IsValid ? null : ToProblem(result);
    }

    public static ValidationProblem ToProblem(ValidationResult result) =>
        TypedResults.ValidationProblem(
            result.ToDictionary(),
            extensions: new Dictionary<string, object?> { ["code"] = "validation_failed" });
}
