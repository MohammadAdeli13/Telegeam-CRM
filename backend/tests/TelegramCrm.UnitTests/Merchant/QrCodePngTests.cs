using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// v0.3.0-b2 FR-10 — the server-side PNG companion of <see cref="QrCodeSvg"/>. The Mini App downloads
/// PNG because Telegram WebView cannot save an SVG blob; the encoder is package-free, so its structure
/// is pinned here: signature, a square 8-bit greyscale IHDR, a zlib IDAT that inflates to one filtered
/// scanline per pixel row, and a valid CRC32 on every chunk.
/// </summary>
public sealed class QrCodePngTests
{
    private static readonly byte[] _signature = [137, 80, 78, 71, 13, 10, 26, 10];

    [Fact]
    public void BuildPng_WritesASquareEightBitGreyscaleImage()
    {
        var png = QrCodePng.BuildPng("https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_demo");

        Assert.True(png.AsSpan(0, 8).SequenceEqual(_signature), "PNG signature");
        Assert.Equal("IHDR", Encoding.ASCII.GetString(png, 12, 4));

        var width = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(16));
        var height = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(20));
        Assert.Equal(width, height);
        Assert.InRange(width, 64, QrCodePng.TargetSize + 2 * 4 * 8);
        Assert.Equal(8, png[24]); // bit depth
        Assert.Equal(0, png[25]); // colour type 0 = greyscale
        Assert.Equal(0, png[28]); // no interlacing

        Assert.Equal(Crc32(png, 12, 4 + 13), BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(29)));
    }

    [Fact]
    public void BuildPng_InflatesToFilteredScanlines()
    {
        var png = QrCodePng.BuildPng("payload");
        var width = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(16));
        var height = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(20));

        var idat = ReadChunk(png, "IDAT");
        using var input = new MemoryStream(idat);
        using var zlib = new ZLibStream(input, CompressionMode.Decompress);
        using var raw = new MemoryStream();
        zlib.CopyTo(raw);

        Assert.Equal(height * (width + 1), (int)raw.Length);
        var bytes = raw.ToArray();
        var qr = Net.Codecrete.QrCodeGenerator.QrCode.EncodeText("payload", Net.Codecrete.QrCodeGenerator.QrCode.Ecc.Quartile);
        const int quietZone = 4;
        var modules = qr.Size + 2 * quietZone;
        var scale = width / modules;
        for (var y = 0; y < height; y++)
        {
            var rowOffset = y * (width + 1);
            Assert.Equal(0, bytes[rowOffset]);
            for (var x = 0; x < width; x++)
            {
                var mx = x / scale - quietZone;
                var my = y / scale - quietZone;
                var expected = mx >= 0 && my >= 0 && mx < qr.Size && my < qr.Size && qr.GetModule(mx, my)
                    ? (byte)0
                    : (byte)255;
                Assert.Equal(expected, bytes[rowOffset + x + 1]);
            }
        }

        AssertAllChunkCrcsValid(png);
    }

    [Fact]
    public void BuildPng_IsDeterministic_AndRejectsNull()
    {
        var a = QrCodePng.BuildPng("same payload");
        var b = QrCodePng.BuildPng("same payload");
        Assert.Equal(a, b);
        Assert.Throws<ArgumentNullException>(() => QrCodePng.BuildPng(null!));
    }

    private static void AssertAllChunkCrcsValid(byte[] png)
    {
        var offset = 8;
        while (offset < png.Length)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(offset));
            Assert.True(length >= 0 && offset + 12 + length <= png.Length);
            var type = Encoding.ASCII.GetString(png, offset + 4, 4);
            Assert.Equal(Crc32(png, offset + 4, length + 4),
                BinaryPrimitives.ReadUInt32BigEndian(png.AsSpan(offset + 8 + length)));
            offset += length + 12;
            if (type == "IEND")
            {
                Assert.Equal(png.Length, offset);
                return;
            }
        }
        Assert.Fail("PNG has no IEND chunk.");
    }

    private static byte[] ReadChunk(byte[] png, string type)
    {
        var offset = 8;
        while (offset < png.Length)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(offset));
            var tag = Encoding.ASCII.GetString(png, offset + 4, 4);
            if (tag == type)
            {
                return png.AsSpan(offset + 8, length).ToArray();
            }
            offset += 12 + length;
        }
        throw new InvalidOperationException($"Chunk {type} not found.");
    }

    private static uint Crc32(byte[] data, int offset, int length)
    {
        var crc = uint.MaxValue;
        for (var i = offset; i < offset + length; i++)
        {
            crc ^= data[i];
            for (var bit = 0; bit < 8; bit++)
            {
                crc = (crc & 1) != 0 ? 0xedb88320u ^ (crc >> 1) : crc >> 1;
            }
        }
        return crc ^ uint.MaxValue;
    }
}
