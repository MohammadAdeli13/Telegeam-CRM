using System.Text;
using System.Text.RegularExpressions;

namespace TelegramCrm.Application.Common;

/// <summary>
/// Canonicalises buyer phone numbers (v0.5.0). The only stored/echoed form is E.164 for an Iranian mobile,
/// <c>+989xxxxxxxxx</c>.
/// </summary>
/// <remarks>
/// <para>
/// Buyers type the same number six ways — <c>09121234567</c>, <c>9121234567</c>, <c>989121234567</c>,
/// <c>+989121234567</c>, <c>00989121234567</c> — and Telegram/Mini App keyboard input often arrives with Persian
/// (U+06F0–U+06F9) or Arabic-Indic (U+0660–U+0669) digits, spaces, dashes, dots and parentheses. All of those are
/// accepted and collapse to one value, so a customer is never duplicated by formatting and an SMS gateway never
/// sees an ambiguous number.
/// </para>
/// <para>
/// This is deliberately stricter than «any E.164»: the shop only ships to Iran, so a <c>+1…</c> number is not
/// «valid but foreign», it is unusable. Anything that is not an Iranian mobile returns <c>null</c> — the callers
/// turn that into <c>invalid_phone</c> and never guess.
/// </para>
/// </remarks>
public static partial class PhoneNumber
{
    /// <summary>Canonical prefix of every accepted number.</summary>
    public const string IranDialCode = "+98";

    /// <summary>Length of <see cref="IranDialCode"/> plus the ten-digit national mobile number.</summary>
    public const int CanonicalLength = 13;

    /// <summary>
    /// Returns the canonical <c>+989xxxxxxxxx</c> form of <paramref name="raw"/>, or <c>null</c> when it is blank,
    /// contains a character that cannot appear in a phone number, or is not an Iranian mobile.
    /// </summary>
    public static string? Normalize(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        // Persian/Arabic-Indic digits first, then keep only the digits: the separators a human types (space, dash,
        // dot, parentheses) carry no information, while anything else — a letter, a second '+' — is a typo we must
        // not paper over.
        var digits = KeepDigits(DigitNormalizer.ToAsciiDigits(raw));
        if (digits is null)
        {
            return null;
        }

        var national = NationalPart(digits);
        return national is not null && Mobile().IsMatch(national) ? IranDialCode + national : null;
    }

    /// <summary>True when <paramref name="raw"/> is already (or normalises to) a canonical Iranian mobile.</summary>
    public static bool IsValid(string? raw) => Normalize(raw) is not null;

    private static string? KeepDigits(string value)
    {
        var builder = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            if (char.IsAsciiDigit(character))
            {
                builder.Append(character);
                continue;
            }

            // Separators and the optional '+' prefix. \u00A0 and \u200C show up from Persian keyboards.
            if (character is ' ' or '\u00A0' or '\u200C' or '\t' or '-' or '.' or '(' or ')' or '+')
            {
                continue;
            }

            return null;
        }

        return builder.Length == 0 ? null : builder.ToString();
    }

    /// <summary>Strips the country/trunk prefix and returns the ten-digit national number, or <c>null</c>.</summary>
    private static string? NationalPart(string digits) => digits switch
    {
        // 09121234567 — national trunk prefix.
        { Length: 11 } when digits[0] == '0' => digits[1..],

        // 9121234567 — bare national number.
        { Length: 10 } => digits,

        // 989121234567 — country code without '+'.
        { Length: 12 } when digits.StartsWith("98", StringComparison.Ordinal) => digits[2..],

        // 00989121234567 — international access prefix.
        { Length: 14 } when digits.StartsWith("0098", StringComparison.Ordinal) => digits[4..],

        _ => null,
    };

    /// <summary>An Iranian mobile: ten digits starting with 9 (operators 90–99).</summary>
    [GeneratedRegex(@"\A9[0-9]{9}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Mobile();
}
