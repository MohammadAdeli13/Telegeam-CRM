using System.Text.RegularExpressions;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>Canonical, bounded channel identifiers accepted by the shop settings surface.</summary>
public static partial class TelegramChannelSetting
{
    public static string? Normalize(string? value)
    {
        var channel = value?.Trim();
        if (string.IsNullOrEmpty(channel))
        {
            return null;
        }

        if (channel.StartsWith("https://t.me/", StringComparison.OrdinalIgnoreCase))
        {
            channel = "@" + channel[13..];
        }
        else if (channel.StartsWith("t.me/", StringComparison.OrdinalIgnoreCase))
        {
            channel = "@" + channel[5..];
        }

        if (Username().IsMatch(channel) || ChannelId().IsMatch(channel))
        {
            return channel;
        }

        throw new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
    }

    [GeneratedRegex(@"\A@[A-Za-z0-9_]{5,32}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Username();

    [GeneratedRegex(@"\A-100[0-9]{10}\z", RegexOptions.CultureInvariant)]
    private static partial Regex ChannelId();
}
