using System.Net;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Merchant;

/// <summary>Builds complete plain text and concise escaped Telegram HTML for a channel post.</summary>
public static class ChannelPostCaption
{
    /// <summary>The compact HTML caption for an album or its prepared article, with an always-visible deep link.</summary>
    public static string BuildHtml(string title, string price, string? compareAt, string link, string linkLabel, int maxLength)
    {
        var last = $"<a href=\"{WebUtility.HtmlEncode(link)}\">{WebUtility.HtmlEncode(linkLabel)}</a>";
        var money = WebUtility.HtmlEncode(price) + (compareAt is null ? "" : $"\n<s>{WebUtility.HtmlEncode(compareAt)}</s>");
        var titleBudget = Math.Max(0, maxLength - last.Length - money.Length - 10);
        return $"<b>{EncodeWithin(title, titleBudget)}</b>\n{money}\n{last}";
    }

    /// <summary>Complete HTML when the content fits the media-caption limit.</summary>
    public static string BuildHtmlComplete(string title, string price, string? compareAt,
        IReadOnlyList<ProductSpecificationDto> specifications, string? description, string link, string linkLabel)
    {
        var lines = new List<string> { $"<b>{WebUtility.HtmlEncode(title)}</b>", WebUtility.HtmlEncode(price) };
        if (compareAt is not null)
        {
            lines.Add($"<s>{WebUtility.HtmlEncode(compareAt)}</s>");
        }
        lines.AddRange(specifications.Select(spec => WebUtility.HtmlEncode(SpecLine(spec))));
        if (description is { Length: > 0 })
        {
            lines.Add(WebUtility.HtmlEncode(description));
        }
        lines.Add($"<a href=\"{WebUtility.HtmlEncode(link)}\">{WebUtility.HtmlEncode(linkLabel)}</a>");
        return string.Join('\n', lines);
    }

    /// <summary>All product content without a transport limit or silent truncation.</summary>
    public static string BuildText(string title, string price, string? compareAt,
        IReadOnlyList<ProductSpecificationDto> specifications, string? description, string link)
    {
        var lines = new List<string> { title, price };
        if (compareAt is not null)
        {
            lines.Add(compareAt);
        }
        lines.AddRange(specifications.Select(SpecLine));
        if (description is { Length: > 0 })
        {
            lines.Add(description);
        }
        lines.Add(link);
        return string.Join('\n', lines);
    }

    private static string SpecLine(ProductSpecificationDto row) =>
        $"{row.Key}: {(row.Values is { Count: > 0 } ? string.Join("، ", row.Values) : row.Value)}";

    private static string EncodeWithin(string text, int budget)
    {
        var result = new System.Text.StringBuilder();
        foreach (var rune in text.EnumerateRunes())
        {
            var encoded = WebUtility.HtmlEncode(rune.ToString());
            if (result.Length + encoded.Length > budget)
            {
                break;
            }
            result.Append(encoded);
        }
        return result.ToString();
    }
}
