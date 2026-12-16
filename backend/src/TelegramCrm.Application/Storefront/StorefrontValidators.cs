using FluentValidation;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Storefront;

/// <summary>Validates <c>POST /storefront/{shopSlug}/cart/validate</c>.</summary>
public sealed class ValidateCartRequestValidator : AbstractValidator<ValidateCartRequest>
{
    public ValidateCartRequestValidator()
    {
        RuleFor(x => x.Items)
            .NotNull()
            .NotEmpty()
            .Must(items => items.Count <= 50)
            .WithMessage("Cart may contain at most 50 line items.");

        RuleForEach(x => x.Items).ChildRules(line =>
        {
            line.RuleFor(l => l.ProductId).NotEmpty();
            line.RuleFor(l => l.Quantity).GreaterThan(0).LessThanOrEqualTo(1000);
            line.RuleFor(l => l.VariantId).NotEmpty().When(l => l.VariantId.HasValue);
        });
    }
}

/// <summary>Validates <c>POST /storefront/{shopSlug}/orders</c>.</summary>
public sealed class PlaceOrderRequestValidator : AbstractValidator<PlaceOrderRequest>
{
    public PlaceOrderRequestValidator()
    {
        RuleFor(x => x.Items)
            .NotNull()
            .NotEmpty()
            .Must(items => items.Count <= 50)
            .WithMessage("An order may contain at most 50 line items.");

        RuleForEach(x => x.Items).ChildRules(line =>
        {
            line.RuleFor(l => l.ProductId).NotEmpty();
            line.RuleFor(l => l.Quantity).GreaterThan(0).LessThanOrEqualTo(1000);
            line.RuleFor(l => l.VariantId).NotEmpty().When(l => l.VariantId.HasValue);
        });

        RuleFor(x => x.Note).MaximumLength(2000);

        // v0.5.0: the buyer phone is mandatory on every checkout path and must be an Iranian mobile. The rules carry
        // the domain codes (not `validation_failed`) and Validation.CheckAsync promotes them to a DomainException, so
        // the Mini App keeps receiving 400 + `phone_required` / `invalid_phone`, byte-identical to the service guard
        // in StorefrontService.PlaceOrderAsync. CascadeMode.Stop keeps one phone failure from producing two codes.
        RuleFor(x => x.Phone)
            .Cascade(CascadeMode.Stop)
            .NotEmpty()
            .WithErrorCode(PhoneRules.RequiredCode)
            .WithMessage(PhoneRules.RequiredMessage)
            .Must(PhoneNumber.IsValid)
            .WithErrorCode(PhoneRules.InvalidCode)
            .WithMessage(PhoneRules.InvalidMessage);

        RuleFor(x => x.PaymentMethod)
            .Must(v => Enum.TryParse<PaymentMethod>(v, ignoreCase: true, out _))
            .WithMessage("PaymentMethod must be None, PayOnDelivery, or CardToCard.")
            .When(x => !string.IsNullOrWhiteSpace(x.PaymentMethod));

        // A submitted coupon code containing any whitespace is a 422 coupon_code_whitespace
        // (v0.3.0-b5 §1.2); an omitted code simply means no coupon.
        RuleFor(x => x.CouponCode)
            .Must(code => !CouponRequestRules.ContainsWhitespace(code))
            .WithErrorCode(CouponRequestRules.CodeWhitespaceErrorCode)
            .When(x => x.CouponCode is not null);
    }
}

/// <summary>Validates <c>POST /storefront/{shopSlug}/addresses</c>.</summary>
public sealed class CreateCustomerAddressRequestValidator : AbstractValidator<CreateCustomerAddressRequest>
{
    public CreateCustomerAddressRequestValidator()
    {
        RuleFor(x => x.Title).NotEmpty().MaximumLength(60);
        RuleFor(x => x.RecipientName).NotEmpty().MaximumLength(150);

        // v0.5.0: an address phone stays optional (the checkout phone is what places the order) but, when the buyer
        // supplies one, it must be an Iranian mobile — otherwise the snapshot would carry an unroutable number.
        RuleFor(x => x.Phone)
            .Must(PhoneNumber.IsValid)
            .WithErrorCode(PhoneRules.InvalidCode)
            .WithMessage(PhoneRules.InvalidMessage)
            .When(x => !string.IsNullOrWhiteSpace(x.Phone));
        RuleFor(x => x.Province).NotEmpty().MaximumLength(80);
        RuleFor(x => x.City).NotEmpty().MaximumLength(80);
        RuleFor(x => x.AddressLine).NotEmpty().MaximumLength(500);
        RuleFor(x => x.Plaque).MaximumLength(20);
        RuleFor(x => x.Unit).MaximumLength(20);
        RuleFor(x => x.PostalCode).MaximumLength(20);
    }
}

/// <summary>Validates <c>PATCH /storefront/{shopSlug}/addresses/{id}</c>.</summary>
public sealed class UpdateCustomerAddressRequestValidator : AbstractValidator<UpdateCustomerAddressRequest>
{
    public UpdateCustomerAddressRequestValidator()
    {
        RuleFor(x => x.Title).NotEmpty().MaximumLength(60).When(x => x.Title is not null);
        RuleFor(x => x.RecipientName).NotEmpty().MaximumLength(150).When(x => x.RecipientName is not null);
        RuleFor(x => x.Phone)
            .Must(PhoneNumber.IsValid)
            .WithErrorCode(PhoneRules.InvalidCode)
            .WithMessage(PhoneRules.InvalidMessage)
            .When(x => !string.IsNullOrWhiteSpace(x.Phone));
        RuleFor(x => x.Province).NotEmpty().MaximumLength(80).When(x => x.Province is not null);
        RuleFor(x => x.City).NotEmpty().MaximumLength(80).When(x => x.City is not null);
        RuleFor(x => x.AddressLine).NotEmpty().MaximumLength(500).When(x => x.AddressLine is not null);
        RuleFor(x => x.Plaque).MaximumLength(20);
        RuleFor(x => x.Unit).MaximumLength(20);
        RuleFor(x => x.PostalCode).MaximumLength(20);
    }
}
