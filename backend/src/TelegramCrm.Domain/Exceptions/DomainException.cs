using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Exceptions;

/// <summary>
/// A business-rule violation. <see cref="Code"/> is surfaced verbatim as the
/// machine-readable <c>code</c> member of the RFC 7807 ProblemDetails response.
/// </summary>
public class DomainException : Exception
{
    public DomainException(string code, string message)
        : base(message)
    {
        Code = code;
    }

    public DomainException(string code, string message, IReadOnlyDictionary<string, object?> details)
        : base(message)
    {
        Code = code;
        Details = details;
    }

    public DomainException(string code, string message, Exception innerException)
        : base(message, innerException)
    {
        Code = code;
    }

    public string Code { get; }

    /// <summary>
    /// Optional machine-readable members merged into the ProblemDetails body (e.g.
    /// <c>currentCurrency</c>, <c>requiredRole</c>). Never contains internal state.
    /// </summary>
    public IReadOnlyDictionary<string, object?> Details { get; } = new Dictionary<string, object?>();
}

/// <summary>Raised when an order transition is not one of the legal edges.</summary>
public sealed class InvalidOrderStatusTransitionException : DomainException
{
    public InvalidOrderStatusTransitionException(OrderStatus from, OrderStatus to)
        : base("invalid_status_transition", $"Order cannot transition from '{from}' to '{to}'.")
    {
        From = from;
        To = to;
    }

    public OrderStatus From { get; }

    public OrderStatus To { get; }
}

/// <summary>
/// Raised when a resource does not exist <em>for the current tenant</em>. Cross-tenant
/// access is deliberately indistinguishable from a missing row, so the API answers 404
/// and never 403 (contract v1.2 §6.4).
/// </summary>
public sealed class NotFoundException : DomainException
{
    public NotFoundException(string code, string message)
        : base(code, message)
    {
    }
}
