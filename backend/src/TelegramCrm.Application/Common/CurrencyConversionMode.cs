namespace TelegramCrm.Application.Common;

/// <summary>
/// The three permitted ways to re-label a shop's currency (ADR-0002 §3.3). Values are the exact
/// wire strings; parsing is case-sensitive.
/// </summary>
public enum CurrencyConversionMode
{
    /// <summary><c>IRR</c> ⇄ <c>IRT</c> at the fixed ratio 10. The only legal mode for that pair.</summary>
    AutoFixedRatio,

    /// <summary>Anything involving <c>USD</c>/<c>EUR</c>, with a caller-supplied rate.</summary>
    CustomExchangeRate,

    /// <summary>Identity: the label changes, the numbers do not. Requires an explicit acknowledgement.</summary>
    KeepRawNumbers,
}
