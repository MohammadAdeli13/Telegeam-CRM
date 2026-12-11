using FluentValidation;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Orders;

/// <summary>Validates <c>PATCH /merchant/orders/{id}/status</c>.</summary>
public sealed class UpdateOrderStatusRequestValidator : AbstractValidator<UpdateOrderStatusRequest>
{
    public UpdateOrderStatusRequestValidator()
    {
        RuleFor(x => x.Status)
            .NotEmpty()
            .Must(s => Enum.TryParse<OrderStatus>(s, ignoreCase: true, out _))
            .WithMessage("Status must be a valid OrderStatus value.");
        RuleFor(x => x.Reason).MaximumLength(500);
        RuleFor(x => x.CarrierName).MaximumLength(80);
        RuleFor(x => x.TrackingCode).MaximumLength(100);
    }
}

/// <summary>Validates <c>POST /merchant/orders/{id}/payment-decision</c>.</summary>
public sealed class PaymentDecisionRequestValidator : AbstractValidator<PaymentDecisionRequest>
{
    public PaymentDecisionRequestValidator()
    {
        RuleFor(x => x.Reason).MaximumLength(500);
    }
}

/// <summary>Validates <c>POST /storefront/{shopSlug}/orders/{id}/cancel</c>.</summary>
public sealed class CancelOrderRequestValidator : AbstractValidator<CancelOrderRequest>
{
    public CancelOrderRequestValidator()
    {
        RuleFor(x => x.Reason).MaximumLength(500);
    }
}

/// <summary>Validates <c>POST /merchant/orders/bulk-status</c> (v0.3.0-c §2.3).</summary>
/// <remarks>
/// Only the shape is checked here (1..50 distinct ids, bounded note). The target status is deliberately not
/// validated as a field: an unknown status is answered as <c>400 invalid_status</c> by the service, matching
/// what the single-order endpoint already returns for the same mistake.
/// </remarks>
public sealed class BulkOrderStatusRequestValidator : AbstractValidator<BulkOrderStatusRequest>
{
    public BulkOrderStatusRequestValidator()
    {
        RuleFor(x => x.OrderIds)
            .NotEmpty()
            .WithMessage("At least one order id is required.");

        RuleFor(x => x)
            .Must(r => r.OrderIds.Distinct().Count() <= OrderBulkStatusService.MaxOrderIds)
            .WithName(nameof(BulkOrderStatusRequest.OrderIds))
            .WithMessage($"At most {OrderBulkStatusService.MaxOrderIds} order ids are allowed per request.")
            .When(r => r.OrderIds is not null);

        RuleFor(x => x.TargetStatus)
            .NotEmpty()
            .WithMessage("A target status is required.");

        RuleFor(x => x.Note).MaximumLength(500);
    }
}

/// <summary>Validates <c>POST /merchant/orders/print-data</c> (v0.3.0-c §2.4).</summary>
public sealed class OrderPrintDataRequestValidator : AbstractValidator<OrderPrintDataRequest>
{
    public OrderPrintDataRequestValidator()
    {
        RuleFor(x => x.OrderIds)
            .NotEmpty()
            .WithMessage("At least one order id is required.");

        RuleFor(x => x)
            .Must(r => r.OrderIds.Distinct().Count() <= OrderPrintDataService.MaxOrderIds)
            .WithName(nameof(OrderPrintDataRequest.OrderIds))
            .WithMessage($"At most {OrderPrintDataService.MaxOrderIds} order ids are allowed per request.")
            .When(r => r.OrderIds is not null);
    }
}
