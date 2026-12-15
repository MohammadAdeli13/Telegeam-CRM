using FluentValidation;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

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

        RuleFor(x => x.Mode)
            .Must(m => m is null || string.Equals(m.Trim(), BulkStatusModes.Atomic, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(m.Trim(), BulkStatusModes.Partial, StringComparison.OrdinalIgnoreCase))
            .WithMessage("Mode must be 'atomic', 'partial' or omitted.");
    }
}

/// <summary>Validates <c>POST /merchant/orders/bulk-status/preview</c> (v0.4.0 §2.4).</summary>
public sealed class BulkOrderStatusPreviewRequestValidator : AbstractValidator<BulkOrderStatusPreviewRequest>
{
    public BulkOrderStatusPreviewRequestValidator()
    {
        RuleFor(x => x.OrderIds)
            .NotEmpty()
            .WithMessage("At least one order id is required.");

        RuleFor(x => x)
            .Must(r => r.OrderIds.Distinct().Count() <= OrderBulkStatusService.MaxOrderIds)
            .WithName(nameof(BulkOrderStatusPreviewRequest.OrderIds))
            .WithMessage($"At most {OrderBulkStatusService.MaxOrderIds} order ids are allowed per request.")
            .When(r => r.OrderIds is not null);

        RuleFor(x => x.TargetStatus)
            .NotEmpty()
            .WithMessage("A target status is required.");
    }
}

/// <summary>Validates <c>PATCH /merchant/orders/{id}/tracking</c> (v0.4.0 §2.6).</summary>
/// <remarks>
/// <c>rowVersion</c> is required: a tracking edit without a concurrency token would silently overwrite a
/// colleague's change. At least one editable field must be present, otherwise the request is a no-op that
/// looks like a success.
/// </remarks>
public sealed class UpdateOrderTrackingRequestValidator : AbstractValidator<UpdateOrderTrackingRequest>
{
    public UpdateOrderTrackingRequestValidator()
    {
        RuleFor(x => x.RowVersion)
            .NotNull()
            .WithMessage("RowVersion is required.");

        RuleFor(x => x)
            .Must(r => !string.IsNullOrWhiteSpace(r.CarrierName) || !string.IsNullOrWhiteSpace(r.TrackingCode))
            .WithMessage("At least one of carrierName or trackingCode is required.")
            .WithName(nameof(UpdateOrderTrackingRequest.TrackingCode));

        RuleFor(x => x.CarrierName)
            .MaximumLength(OrderTrackingRules.MaxCarrierLength)
            .When(x => !string.IsNullOrWhiteSpace(x.CarrierName));

        RuleFor(x => x.TrackingCode)
            .Must(c => OrderTrackingRules.TryNormalizeTrackingCode(c, out _))
            .WithMessage(
                $"A tracking code must be {OrderTrackingRules.MinTrackingCodeLength}..{OrderTrackingRules.MaxTrackingCodeLength} characters of [A-Za-z0-9._-].")
            .When(x => !string.IsNullOrWhiteSpace(x.TrackingCode));
    }
}

/// <summary>Validates <c>POST /merchant/orders/print-document</c> (v0.3.5-a appendix A.3).</summary>
/// <remarks>
/// This is not a FluentValidation validator on purpose: every rejection has its own deterministic 422
/// <c>print_document_*</c> code, and <c>Validation.CheckAsync</c> would flatten the whole family into a
/// single <c>400 validation_failed</c>. The table below is the contract, in the order the checks run.
/// </remarks>
public static class PrintDocumentValidator
{
    /// <summary>Checks shape and vocabulary, then returns the normalised request the renderer consumes.</summary>
    /// <exception cref="DomainException">One of the <c>print_document_*</c> 422 codes.</exception>
    public static NormalizedPrintDocumentRequest Validate(PrintDocumentRequest request)
    {
        if (request.OrderIds is null || request.OrderIds.Count == 0)
        {
            throw new DomainException(
                "print_document_orders_required",
                "At least one order id is required to build a print file.");
        }

        var orderIds = Deduplicate(request.OrderIds);
        if (orderIds.Count > PrintDocumentOptions.MaxOrderIds)
        {
            throw new DomainException(
                "print_document_too_many_orders",
                $"At most {PrintDocumentOptions.MaxOrderIds} distinct order ids are allowed per print file.");
        }

        var docType = NormalizeAlias(request.DocType);
        if (docType is not (PrintDocumentOptions.DocTypeInvoice or PrintDocumentOptions.DocTypeLabel or PrintDocumentOptions.DocTypeBoth))
        {
            throw new DomainException(
                "print_document_doc_type_invalid",
                "DocType must be 'invoice', 'label' or 'both'.");
        }

        var paperSize = NormalizeAlias(request.PaperSize);
        if (paperSize is not (PrintDocumentOptions.PaperA4 or PrintDocumentOptions.PaperThermal))
        {
            throw new DomainException(
                "print_document_paper_size_invalid",
                "PaperSize must be 'a4' or 'thermal'.");
        }

        var lang = NormalizeAlias(request.Lang);
        if (lang is not (PrintDocumentOptions.LangFa or PrintDocumentOptions.LangEn))
        {
            throw new DomainException(
                "print_document_lang_invalid",
                "Lang must be 'fa' or 'en'.");
        }

        return new NormalizedPrintDocumentRequest(orderIds, docType, paperSize, lang);
    }

    private static List<Guid> Deduplicate(IReadOnlyList<Guid> orderIds)
    {
        var seen = new HashSet<Guid>();
        var unique = new List<Guid>(Math.Min(orderIds.Count, PrintDocumentOptions.MaxOrderIds + 1));

        foreach (var id in orderIds)
        {
            if (seen.Add(id))
            {
                unique.Add(id);
            }
        }

        return unique;
    }

    /// <summary>Trims and lowercases a wire enum; anything unusable is returned verbatim so the caller rejects it.</summary>
    private static string NormalizeAlias(string? value) => value?.Trim().ToLowerInvariant() ?? string.Empty;

    /// <summary>
    /// Validates the <c>?format=</c> query selector (v0.4.1-contract §C.3). Unlike the body enums this one is
    /// case-sensitive and is never trimmed: the format decides how a legally meaningful document is
    /// delivered, so the client says exactly what it means. Absent (or empty) means <c>html</c>, i.e. the
    /// pre-v0.4.1 behaviour.
    /// </summary>
    /// <exception cref="DomainException">422 <c>print_document_invalid_format</c> for any other value.</exception>
    public static string ValidateFormat(string? format)
    {
        if (string.IsNullOrEmpty(format))
        {
            return PrintDocumentOptions.FormatHtml;
        }

        return format switch
        {
            PrintDocumentOptions.FormatHtml => PrintDocumentOptions.FormatHtml,
            PrintDocumentOptions.FormatPdf => PrintDocumentOptions.FormatPdf,
            _ => throw new DomainException(
                "print_document_invalid_format",
                "Format must be 'html' or 'pdf' (case-sensitive)."),
        };
    }
}

/// <summary>The validated, normalised shape of <see cref="PrintDocumentRequest"/>.</summary>
public sealed record NormalizedPrintDocumentRequest(
    IReadOnlyList<Guid> OrderIds,
    string DocType,
    string PaperSize,
    string Lang);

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
