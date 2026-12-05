using System.Text;

namespace TelegramCrm.Application.Common;

/// <summary>
/// Maps the Persian (U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digit blocks to ASCII, so a merchant
/// typing «۱۰۰۳» into the orders search box matches the same order as «1003» (W6-6).
/// </summary>
/// <remarks>
/// Only the decimal digits are mapped: every other character is copied unchanged, so names, phone numbers and
/// tracking codes keep their own script. The result is safe to hand to a SQL <c>LIKE</c> pattern and to an
/// order-number <c>Contains</c> comparison.
/// </remarks>
public static class DigitNormalizer
{
    private const char _persianZero = '\u06F0';
    private const char _arabicIndicZero = '\u0660';

    /// <summary>Returns <paramref name="value"/> with Persian and Arabic-Indic digits replaced by ASCII digits.</summary>
    public static string ToAsciiDigits(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        StringBuilder? builder = null;
        for (var index = 0; index < value.Length; index++)
        {
            var current = value[index];
            var ascii = current switch
            {
                >= _persianZero and <= '\u06F9' => (char)('0' + (current - _persianZero)),
                >= _arabicIndicZero and <= '\u0669' => (char)('0' + (current - _arabicIndicZero)),
                _ => current,
            };

            if (builder is null && ascii != current)
            {
                builder = new StringBuilder(value.Length);
                builder.Append(value, 0, index);
            }

            builder?.Append(ascii);
        }

        return builder?.ToString() ?? value;
    }
}
