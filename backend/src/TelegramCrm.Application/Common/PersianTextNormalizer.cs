namespace TelegramCrm.Application.Common;

/// <summary>
/// Normalizes merchant-authored Persian specification text (v0.11.0 contract §1.4): trim, then fold the
/// Arabic presentation variants of the two Persian letters that keyboards mix freely — <c>ي</c> (U+064A)
/// to <c>ی</c> (U+06CC) and <c>ك</c> (U+0643) to <c>ک</c> (U+06A9) — so two spellings of the same value
/// are stored identically and compare equal. Length caps are applied by the caller on the normalized text.
/// </summary>
public static class PersianTextNormalizer
{
    /// <summary>Maximum stored length of a custom select value (contract §1.4).</summary>
    public const int CustomValueMaxLength = 200;

    /// <summary>Trims and folds <c>ي</c>/<c>ك</c> to <c>ی</c>/<c>ک</c>. Null/whitespace becomes <c>null</c>.</summary>
    public static string? Normalize(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        return value
            .Trim()
            .Replace('\u064A', '\u06CC') // ARABIC LETTER YEH -> FARSI YEH
            .Replace('\u0643', '\u06A9'); // ARABIC LETTER KAF -> KEHEH
    }

    /// <summary>
    /// Latin digits (ASCII 0-9) to Persian digits (U+06F0..U+06F9), used by the server-formatted PDP
    /// <c>displayValue</c> in FA (contract §5.4 bug 2). Decimal separators and units are left untouched.
    /// </summary>
    public static string ToPersianDigits(string value)
    {
        return value
            .Replace('0', '\u06F0')
            .Replace('1', '\u06F1')
            .Replace('2', '\u06F2')
            .Replace('3', '\u06F3')
            .Replace('4', '\u06F4')
            .Replace('5', '\u06F5')
            .Replace('6', '\u06F6')
            .Replace('7', '\u06F7')
            .Replace('8', '\u06F8')
            .Replace('9', '\u06F9');
    }
}
