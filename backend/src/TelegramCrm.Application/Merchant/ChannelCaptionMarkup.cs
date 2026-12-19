using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// The measurement, escaping and bidi primitives the channel-post composer is built on (v0.4.1-contract §A.3, §A.4).
/// </summary>
/// <remarks>
/// <para>
/// Telegram does not count the wire string: it parses the HTML, then applies the 1024/4096 limit to the text a reader
/// actually sees, in UTF-16 code units. Measuring <c>html.Length</c> therefore over-counts by the markup and lets a cut
/// land inside a tag — which is exactly the bug that produced «can't parse entities» in v0.4.0. Everything here works on
/// a token stream instead: tags weigh nothing, an entity weighs the one character it decodes to, and plain text weighs
/// its own length.
/// </para>
/// <para>
/// Only the tags the composer is allowed to emit are recognised (<c>b</c>, <c>s</c>, <c>a</c>, <c>blockquote</c> and
/// their closers). A <c>&lt;</c> that does not open one of those is text, so measuring a caption cannot be fooled by a
/// merchant typing «a &lt; b» into a description.
/// </para>
/// </remarks>
public static class ChannelCaptionMarkup
{
    /// <summary>Left-to-right mark. Wraps an LTR value so the RTL line order around it cannot reorder its tokens.</summary>
    public const string Lrm = "\u200E";

    private static readonly string[] _openTags = ["b", "s", "a", "blockquote"];

    /// <summary>
    /// Visible length of <paramref name="html"/> as the Bot API counts it: tags removed, entities decoded to one
    /// character, everything else measured in UTF-16 code units.
    /// </summary>
    public static int VisibleLength(string? html)
    {
        if (string.IsNullOrEmpty(html))
        {
            return 0;
        }

        var total = 0;
        var index = 0;
        while (index < html.Length)
        {
            if (TryReadTag(html, index, out var tagLength))
            {
                index = tagLength;
                continue;
            }

            if (html[index] == '&' && TryReadEntity(html, index, out var entityLength))
            {
                total++; // &amp; is one visible character, not five
                index = entityLength;
                continue;
            }

            // A surrogate pair is two UTF-16 code units, the way Telegram counts it — and it must be consumed whole,
            // or the low surrogate is counted a second time and every emoji inflates the caption by one character.
            if (index + 1 < html.Length && char.IsHighSurrogate(html[index]) && char.IsLowSurrogate(html[index + 1]))
            {
                total += 2;
                index += 2;
                continue;
            }

            total++;
            index++;
        }

        return total;
    }

    /// <summary>
    /// True when every tag in <paramref name="html"/> is closed exactly once and never interleaved — the property that
    /// makes «no tag is ever sliced» enforceable instead of aspirational (§A.5.8).
    /// </summary>
    public static bool BalancedTags(string? html)
    {
        if (string.IsNullOrEmpty(html))
        {
            return true;
        }

        var stack = new Stack<string>();
        var index = 0;
        while (index < html.Length)
        {
            if (html[index] != '<' || !TryReadTag(html, index, out var tagLength))
            {
                index++; // a lone '<' that opens no known tag is text, never markup
                continue;
            }

            var raw = html[index..tagLength];
            if (raw.StartsWith("</", StringComparison.Ordinal))
            {
                var closing = raw[2..^1].Trim();
                if (stack.Count == 0 || !string.Equals(stack.Pop(), closing, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }
            }
            else
            {
                stack.Push(TagName(raw));
            }

            index = tagLength;
        }

        return stack.Count == 0;
    }

    /// <summary>
    /// True when the string carries no unbalanced markup. Used as an assertion at the composer boundary: a merchant
    /// string that is not escaped before composition would sail through here and then be rejected by the Bot API.
    /// </summary>
    public static bool HasWellFormedMarkup(string html) => BalancedTags(html);

    /// <summary>
    /// Escapes a merchant value for Telegram HTML without translating valid Unicode text to numeric entities.
    /// Only the four characters that can alter the markup grammar are escaped; apostrophes and non-ASCII code points
    /// are safe in the text nodes and preserving them keeps UTF-8 emoji (including regional-indicator flags) intact.
    /// Our own markup is added after this method, never escaped by it.
    /// </summary>
    public static string Escape(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        var builder = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            builder.Append(character switch
            {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '\"' => "&quot;",
                _ => character.ToString(),
            });
        }

        return builder.ToString();
    }

    /// <summary>
    /// Collapses every run of whitespace — newlines included — to a single space and trims (§A.2 G10). A value must
    /// never introduce a second blank line, or it would break the block grammar from the inside.
    /// </summary>
    public static string CollapseToSingleLine(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        var builder = new StringBuilder(value.Length);
        var pendingSpace = false;
        foreach (var character in value)
        {
            if (char.IsWhiteSpace(character))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }

            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }

            builder.Append(character);
        }

        return builder.ToString();
    }

    /// <summary>
    /// Wraps an LTR value in LRM marks so it survives a right-to-left line (§A.3): a Persian reader must see
    /// «‎Core i7 1150P‎» and not a reordered «i7 Core P1150».
    /// </summary>
    /// <remarks>
    /// The pair is deliberately symmetric and uses LRM only. RLM (U+200F) and FSI/PDI (U+2066…U+2069) are <em>not</em>
    /// used here: older clients render those as a visible box, and the wave's whole point is a caption that looks the
    /// same everywhere.
    /// </remarks>
    public static string IsolateLtr(string? value)
    {
        if (string.IsNullOrEmpty(value) || !NeedsLtrIsolation(value))
        {
            return value ?? string.Empty;
        }

        return Lrm + value + Lrm;
    }

    /// <summary>
    /// True when <paramref name="value"/> is worth isolating: either it is entirely ASCII printable (a latin/technical
    /// token, where bidi reordering is most likely) or it starts and ends with an LTR/digit run.
    /// </summary>
    public static bool NeedsLtrIsolation(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return false;
        }

        var allAsciiPrintable = true;
        foreach (var character in value)
        {
            if (character is < ' ' or > '~')
            {
                allAsciiPrintable = false;
                break;
            }
        }

        if (allAsciiPrintable)
        {
            return true;
        }

        return IsLeftToRightStrong(value[0]) && IsLeftToRightStrong(value[^1]);
    }

    /// <summary>
    /// True for a character that carries left-to-right directionality: latin letters, Latin-1 to Latin-Extended-B,
    /// Greek/Cyrillic, Devanagari-block scripts and their extended forms. Digits are included only when they are ASCII,
    /// because Persian/Arabic-Indic digits belong to the RTL run and isolating them would break the line order.
    /// </summary>
    public static bool IsLeftToRightStrong(char character)
    {
        if (character is >= '0' and <= '9')
        {
            return true;
        }

        if (character is >= 'A' and <= 'Z' or >= 'a' and <= 'z')
        {
            return true;
        }

        return character is >= '\u00C0' and <= '\u02AF'
            or >= '\u0370' and <= '\u052F'
            or >= '\u0900' and <= '\u0DFF'
            or >= '\u1E00' and <= '\u1FFF';
    }

    /// <summary>
    /// Splits on sentence terminators (§A.5 rule 2): <c>.</c> <c>?</c> <c>!</c> <c>؟</c> <c>۔</c> <c>;</c> <c>،</c>
    /// <c>:</c> and a newline. Each returned chunk keeps its terminator, so joining the chunks reproduces the input.
    /// </summary>
    public static IReadOnlyList<string> SplitSentences(string text) =>
        Split(text, static character => character is '.' or '?' or '!' or '؟' or '۔' or ';' or '،' or ':' or '\n');

    /// <summary>Splits on whitespace, keeping the whitespace with the chunk before it (§A.5 rule 2, second fallback).</summary>
    public static IReadOnlyList<string> SplitWords(string text) =>
        Split(text, static character => char.IsWhiteSpace(character));

    /// <summary>
    /// Splits between code points, never inside a surrogate pair (§A.5 rule 2, last fallback).
    /// </summary>
    public static IReadOnlyList<string> SplitCodePoints(string text)
    {
        var parts = new List<string>(text.Length);
        var index = 0;
        while (index < text.Length)
        {
            var length = char.IsHighSurrogate(text[index]) && index + 1 < text.Length ? 2 : 1;
            parts.Add(text.Substring(index, length));
            index += length;
        }

        return parts;
    }

    /// <summary>
    /// Recognises a tag the composer may emit and returns its length; <c>false</c> means the angle bracket is text.
    /// </summary>
    private static bool TryReadTag(string html, int index, out int length)
    {
        length = 0;
        if (html[index] != '<')
        {
            return false;
        }

        var close = html.IndexOf('>', index + 1);
        if (close < 0 || close - index > 2048)
        {
            return false; // an anchor can carry a long capability URL, so the cap is generous but still bounded
        }

        var raw = html[(index + 1)..close];
        var name = raw.StartsWith('/') ? raw[1..] : raw;
        var space = name.IndexOf(' ');
        if (space >= 0)
        {
            name = name[..space];
        }

        if (!_openTags.Contains(name, StringComparer.OrdinalIgnoreCase))
        {
            return false;
        }

        length = close + 1;
        return true;
    }

    /// <summary>Recognises <c>&amp;amp;</c>-style entities and returns the index just past the semicolon.</summary>
    private static bool TryReadEntity(string html, int index, out int length)
    {
        length = 0;
        var close = html.IndexOf(';', index + 1);
        if (close < 0 || close - index > 10)
        {
            return false;
        }

        var body = html[(index + 1)..close];
        var valid = body.StartsWith('#')
            ? body.Length > 2 && (body[1] is 'x' or 'X'
                ? IsHexDigits(body.AsSpan(2))
                : IsDigits(body.AsSpan(1)))
            : body.Length > 0 && body.All(char.IsAsciiLetter);
        if (!valid)
        {
            return false;
        }

        length = close + 1;
        return true;
    }

    private static bool IsDigits(ReadOnlySpan<char> span)
    {
        if (span.Length == 0)
        {
            return false;
        }

        foreach (var character in span)
        {
            if (!char.IsAsciiDigit(character))
            {
                return false;
            }
        }

        return true;
    }

    private static bool IsHexDigits(ReadOnlySpan<char> span)
    {
        if (span.Length == 0)
        {
            return false;
        }

        foreach (var character in span)
        {
            if (!char.IsAsciiHexDigit(character))
            {
                return false;
            }
        }

        return true;
    }

    private static string TagName(string raw)
    {
        var name = raw.Trim('<', '>');
        if (name.StartsWith('/'))
        {
            return string.Empty;
        }

        var space = name.IndexOf(' ');
        return space >= 0 ? name[..space] : name;
    }

    private static List<string> Split(string text, Func<char, bool> isTerminator)
    {
        var parts = new List<string>();
        if (string.IsNullOrEmpty(text))
        {
            return parts;
        }

        var start = 0;
        for (var index = 0; index < text.Length; index++)
        {
            if (!isTerminator(text[index]))
            {
                continue;
            }

            parts.Add(text[start..(index + 1)]);
            start = index + 1;
        }

        if (start < text.Length)
        {
            parts.Add(text[start..]);
        }

        return parts;
    }

    /// <summary>Formats an invariant number for logs and assertions (kept here so callers need no culture of their own).</summary>
    internal static string Invariant(int value) => value.ToString(CultureInfo.InvariantCulture);

    /// <summary>Fails the debug build when the composer is about to hand a malformed caption to the transport.</summary>
    [Conditional("DEBUG")]
    internal static void AssertWellFormed(string html, int ceiling)
    {
        Debug.Assert(BalancedTags(html), "The composed caption has unbalanced markup.");
        Debug.Assert(VisibleLength(html) <= ceiling, "The composed caption exceeds its visible-length ceiling.");
    }
}
