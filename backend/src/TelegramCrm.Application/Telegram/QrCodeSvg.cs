using System.Globalization;
using System.Text;
using Net.Codecrete.QrCodeGenerator;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Server-side QR rendering (W5, ADR-0008 §5). One <c>Net.Codecrete.QrCodeGenerator</c> encode plus a hand-written
/// SVG writer, so the response carries exactly the requested pixel size and zero bundle bytes on the client.
/// </summary>
/// <remarks>
/// <para>
/// Deliberately pure and static: <see cref="BuildSvg"/> is a deterministic function of (payload, size), which is what
/// lets a test assert the <em>encoded payload</em> by comparing the endpoint's bytes with a locally built SVG instead
/// of decoding a QR matrix.
/// </para>
/// <para>
/// Error correction level Q (quartile, ~25% recovery) is the level camera-scanned codes normally use: high enough
/// for a printed or screen-read sticker, without inflating the module count the way level H does.
/// </para>
/// </remarks>
public static class QrCodeSvg
{
    /// <summary>Size used when the caller asks for nothing (or for a non-positive size).</summary>
    public const int DefaultSize = 512;

    /// <summary>Smallest accepted pixel size — below this a scan on a mid-range phone screen gets unreliable.</summary>
    public const int MinSize = 128;

    /// <summary>Largest accepted pixel size — a QR is never useful above this and the SVG path grows with it.</summary>
    public const int MaxSize = 1024;

    /// <summary>Quiet zone, in modules, on every side (the QR specification asks for at least 4).</summary>
    private const int _quietZoneModules = 4;

    private const string _foreground = "#000000";
    private const string _background = "#ffffff";

    /// <summary>Clamps a requested pixel size into <see cref="MinSize"/>..<see cref="MaxSize"/>.</summary>
    public static int ClampSize(int size) =>
        size <= 0 ? DefaultSize : Math.Clamp(size, MinSize, MaxSize);

    /// <summary>
    /// Renders <paramref name="payload"/> as a standalone SVG document of <paramref name="size"/> by
    /// <paramref name="size"/> pixels (clamped), with a four-module quiet zone and a white background.
    /// </summary>
    public static string BuildSvg(string payload, int size = DefaultSize)
    {
        ArgumentNullException.ThrowIfNull(payload);

        var qr = QrCode.EncodeText(payload, QrCode.Ecc.Quartile);
        var pixels = ClampSize(size);
        var modules = qr.Size + (2 * _quietZoneModules);

        var path = new StringBuilder(qr.Size * 8);

        // One rectangle per horizontal run of dark modules, merged into a single path: a QR of version 5 has ~200
        // runs in total, so this stays a few kilobytes even at the largest version.
        for (var y = 0; y < qr.Size; y++)
        {
            var x = 0;
            while (x < qr.Size)
            {
                if (!qr.GetModule(x, y))
                {
                    x++;
                    continue;
                }

                var start = x;
                while (x < qr.Size && qr.GetModule(x, y))
                {
                    x++;
                }

                var width = x - start;
                path.Append('M')
                    .Append((start + _quietZoneModules).ToString(CultureInfo.InvariantCulture))
                    .Append(' ')
                    .Append((y + _quietZoneModules).ToString(CultureInfo.InvariantCulture))
                    .Append('h')
                    .Append(width.ToString(CultureInfo.InvariantCulture))
                    .Append("v1h-")
                    .Append(width.ToString(CultureInfo.InvariantCulture))
                    .Append('z');
            }
        }

        var svg = new StringBuilder(path.Length + 320);
        svg.Append("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"")
            .Append(pixels.ToString(CultureInfo.InvariantCulture))
            .Append("\" height=\"")
            .Append(pixels.ToString(CultureInfo.InvariantCulture))
            .Append("\" viewBox=\"0 0 ")
            .Append(modules.ToString(CultureInfo.InvariantCulture))
            .Append(' ')
            .Append(modules.ToString(CultureInfo.InvariantCulture))
            .Append("\" shape-rendering=\"crispEdges\" role=\"img\">")
            .Append("<rect width=\"100%\" height=\"100%\" fill=\"")
            .Append(_background)
            .Append("\"/>")
            .Append("<path d=\"")
            .Append(path)
            .Append("\" fill=\"")
            .Append(_foreground)
            .Append("\"/>")
            .Append("</svg>");

        return svg.ToString();
    }
}
