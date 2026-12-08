using System.Xml.Linq;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// W5 QR rendering: <see cref="QrCodeSvg.BuildSvg"/> is the oracle the integration tests compare the endpoint's bytes
/// against, so its own contract is pinned here — well-formed XML, the requested pixel size, a real quiet zone, and
/// payload sensitivity (two different links can never produce the same matrix).
/// </summary>
public sealed class QrCodeSvgTests
{
    private const string _payload = "https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_demo__p_ABC234";

    [Fact]
    public void BuildSvg_ProducesWellFormedSvg_WithTheRequestedPixelSize()
    {
        var svg = QrCodeSvg.BuildSvg(_payload, 256);

        var document = XDocument.Parse(svg);
        var root = document.Root!;

        Assert.Equal("svg", root.Name.LocalName);
        Assert.Equal("http://www.w3.org/2000/svg", root.Name.NamespaceName);
        Assert.Equal("256", root.Attribute("width")!.Value);
        Assert.Equal("256", root.Attribute("height")!.Value);

        // The viewBox is the module grid: the QR's own size plus a four-module quiet zone on each side.
        var viewBox = root.Attribute("viewBox")!.Value.Split(' ');
        Assert.Equal("0", viewBox[0]);
        Assert.Equal("0", viewBox[1]);
        Assert.Equal(viewBox[2], viewBox[3]);

        var modules = int.Parse(viewBox[2], System.Globalization.CultureInfo.InvariantCulture);
        Assert.InRange(modules, 21 + 8, 177 + 8);

        // Exactly one background rectangle and one dark path.
        Assert.Equal(2, root.Elements().Count());
        Assert.Contains(root.Elements(), e => e.Name.LocalName == "path");
    }

    [Fact]
    public void BuildSvg_ClampsTheSize_AndUsesTheDefaultForAnUnsetValue()
    {
        Assert.Equal(QrCodeSvg.DefaultSize, QrCodeSvg.ClampSize(0));
        Assert.Equal(QrCodeSvg.DefaultSize, QrCodeSvg.ClampSize(-10));
        Assert.Equal(QrCodeSvg.MinSize, QrCodeSvg.ClampSize(1));
        Assert.Equal(QrCodeSvg.MaxSize, QrCodeSvg.ClampSize(4096));

        // A clamped request renders at the clamped size, not at the requested one.
        Assert.Contains(
            $"width=\"{QrCodeSvg.MaxSize}\"",
            QrCodeSvg.BuildSvg(_payload, 4096),
            StringComparison.Ordinal);

        Assert.Contains(
            $"width=\"{QrCodeSvg.DefaultSize}\"",
            QrCodeSvg.BuildSvg(_payload, 0),
            StringComparison.Ordinal);
    }

    [Fact]
    public void BuildSvg_IsDeterministic_AndEncodesThePayload()
    {
        // Same payload → identical bytes (the integration tests rely on this equality as their payload oracle).
        Assert.Equal(QrCodeSvg.BuildSvg(_payload, 512), QrCodeSvg.BuildSvg(_payload, 512));

        // A different payload → a different matrix. A QR renderer that silently ignored its input would pass the
        // well-formedness assertions above and fail here.
        Assert.NotEqual(
            QrCodeSvg.BuildSvg(_payload, 512),
            QrCodeSvg.BuildSvg(_payload + "x", 512));
    }
}
