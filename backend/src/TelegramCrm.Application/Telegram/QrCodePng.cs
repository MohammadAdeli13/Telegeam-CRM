using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using Net.Codecrete.QrCodeGenerator;

namespace TelegramCrm.Application.Telegram;

/// <summary>Package-free, 8-bit greyscale PNG of the same quartile QR matrix as QrCodeSvg.</summary>
public static class QrCodePng
{
    public const int TargetSize = 640;
    private const int _quietZone = 4;
    private static readonly uint[] _crcTable = BuildCrcTable();

    public static byte[] BuildPng(string payload)
    {
        ArgumentNullException.ThrowIfNull(payload);
        var qr = QrCode.EncodeText(payload, QrCode.Ecc.Quartile);
        var modules = qr.Size + 2 * _quietZone;
        var scale = Math.Max(1, TargetSize / modules);
        var pixels = modules * scale;
        using var output = new MemoryStream();
        output.Write([137, 80, 78, 71, 13, 10, 26, 10]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, pixels);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), pixels);
        header[8] = 8; // Eight bits per sample, color type 0 (greyscale), no interlacing.
        WriteChunk(output, "IHDR", header);
        using var compressed = new MemoryStream();
        // ZLibStream writes the zlib header, deflate payload and Adler32 trailer.
        using (var zlib = new ZLibStream(compressed, CompressionLevel.Optimal, leaveOpen: true))
        {
            var row = new byte[pixels + 1];
            for (var y = 0; y < pixels; y++)
            {
                row[0] = 0; // PNG filter None.
                for (var x = 0; x < pixels; x++)
                {
                    var mx = x / scale - _quietZone;
                    var my = y / scale - _quietZone;
                    row[x + 1] = mx >= 0 && my >= 0 && mx < qr.Size && my < qr.Size && qr.GetModule(mx, my)
                        ? (byte)0 : (byte)255;
                }
                zlib.Write(row);
            }
        }
        WriteChunk(output, "IDAT", compressed.ToArray());
        WriteChunk(output, "IEND", []);
        return output.ToArray();
    }

    private static void WriteChunk(Stream output, string type, byte[] data)
    {
        Span<byte> number = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(number, data.Length);
        output.Write(number);
        var tag = Encoding.ASCII.GetBytes(type);
        output.Write(tag);
        output.Write(data);
        var crc = uint.MaxValue;
        foreach (var b in tag)
        {
            crc = _crcTable[(crc ^ b) & 255] ^ (crc >> 8);
        }
        foreach (var b in data)
        {
            crc = _crcTable[(crc ^ b) & 255] ^ (crc >> 8);
        }
        BinaryPrimitives.WriteUInt32BigEndian(number, crc ^ uint.MaxValue);
        output.Write(number);
    }

    private static uint[] BuildCrcTable()
    {
        var table = new uint[256];
        for (uint n = 0; n < table.Length; n++)
        {
            var value = n;
            for (var bit = 0; bit < 8; bit++)
            {
                value = (value & 1) != 0 ? 0xedb88320u ^ (value >> 1) : value >> 1;
            }
            table[n] = value;
        }
        return table;
    }
}
