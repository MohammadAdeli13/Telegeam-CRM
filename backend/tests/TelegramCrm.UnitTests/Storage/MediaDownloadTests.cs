using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.UnitTests.Storage;

/// <summary>
/// Wave 10 A-5 — the guard rails behind <c>?download=1</c> on the public media route: the path
/// resolver must never escape the storage root, and the attachment file name must be header-safe by
/// construction (ASCII only, no quote/CR/LF/backslash/control characters, never empty).
/// </summary>
public sealed class MediaDownloadTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), $"crm-media-unit-{Guid.NewGuid():N}");

    public MediaDownloadTests() => Directory.CreateDirectory(_root);

    [Theory]
    [InlineData("a.png", "a.png")]
    [InlineData("\"quoted\".png", "-quoted-.png")]
    [InlineData("a\r\nX-Injected: 1.png", "a--X-Injected--1.png")]
    [InlineData("photo.webp", "photo.webp")]
    [InlineData("IMG_0001.JPG", "IMG_0001.jpg")]
    public void BuildAttachmentFileName_KeepsOnlyHeaderSafeAscii(string storedName, string expected)
    {
        var name = MediaDownload.BuildAttachmentFileName(storedName);

        Assert.Equal(expected, name);
        Assert.Matches("^[A-Za-z0-9._-]+$", name);
        Assert.DoesNotContain('"', name);
        Assert.DoesNotContain('\r', name);
        Assert.DoesNotContain('\n', name);
        Assert.DoesNotContain('\\', name);
    }

    [Fact]
    public void BuildAttachmentFileName_ReplacesNonAsciiAndControlCharacters()
    {
        var name = MediaDownload.BuildAttachmentFileName("محصول\u0000\t.png");

        Assert.Matches("^[A-Za-z0-9._-]+$", name);
        Assert.EndsWith(".png", name, StringComparison.Ordinal);
        Assert.DoesNotContain('\u0000', name);
        Assert.All(name, character => Assert.True(character < 0x80, $"Non-ASCII character {character} leaked."));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData(".png")]
    [InlineData("...")]
    public void BuildAttachmentFileName_IsNeverEmpty(string? storedName)
    {
        var name = MediaDownload.BuildAttachmentFileName(storedName);

        Assert.False(string.IsNullOrWhiteSpace(name));
        Assert.Matches("^[A-Za-z0-9._-]+$", name);
        Assert.DoesNotContain("..", name);
    }

    [Fact]
    public void BuildAttachmentFileName_CapsTheLengthButKeepsTheExtension()
    {
        var name = MediaDownload.BuildAttachmentFileName(new string('a', 240) + ".jpeg");

        Assert.True(name.Length <= 80, $"Name length was {name.Length}.");
        Assert.EndsWith(".jpeg", name, StringComparison.Ordinal);
        Assert.Equal(80, name.Length);
    }

    [Fact]
    public void BuildAttachmentFileName_DoesNotAdvertiseAnUnknownExtension()
    {
        var name = MediaDownload.BuildAttachmentFileName("payload.exe");

        Assert.Equal("payload", name);
    }

    [Fact]
    public void TryResolve_ReturnsTheFileForAnAllowedExtensionInsideTheRoot()
    {
        var relative = WriteFile("tenant/products/id/a.png");

        var target = MediaDownload.TryResolve(_root, relative);

        Assert.NotNull(target);
        Assert.Equal("image/png", target!.ContentType);
        Assert.Equal(Path.GetFullPath(Path.Combine(_root, relative)), target.FullPath);
        Assert.Equal("a.png", target.DownloadFileName);
    }

    [Theory]
    [InlineData("../outside.png")]
    [InlineData("tenant/../../outside.png")]
    [InlineData("tenant/products/../../../etc/passwd.png")]
    [InlineData("..\\outside.png")]
    // NOTE: the encoded `..%2f` form is an HTTP-layer concern — Kestrel keeps the separator
    // percent-encoded, so the resolver only ever sees it as a literal file name. That case is
    // asserted end-to-end in Wave10MediaDownloadTests.TraversalAndAbsolutePaths_Are404.
    [InlineData("/etc/passwd.png")]
    [InlineData("//etc/passwd.png")]
    public void TryResolve_RefusesTraversalAndAbsoluteInput(string relative)
    {
        Assert.Null(MediaDownload.TryResolve(_root, relative));
    }

    [Fact]
    public void TryResolve_RefusesAnAbsolutePathToAFileThatExists()
    {
        var relative = WriteFile("tenant/a.png");
        var absolute = Path.Combine(_root, relative);

        Assert.Null(MediaDownload.TryResolve(_root, absolute));
    }

    [Fact]
    public void TryResolve_RefusesExtensionsOutsideTheAllowList()
    {
        var text = WriteFile("tenant/notes.txt");
        var html = WriteFile("tenant/page.html");

        Assert.Null(MediaDownload.TryResolve(_root, text));
        Assert.Null(MediaDownload.TryResolve(_root, html));
    }

    [Fact]
    public void TryResolve_RefusesMissingTargetsAndDirectories()
    {
        Directory.CreateDirectory(Path.Combine(_root, "tenant"));

        Assert.Null(MediaDownload.TryResolve(_root, "tenant/missing.png"));
        Assert.Null(MediaDownload.TryResolve(_root, "tenant"));
        Assert.Null(MediaDownload.TryResolve(_root, string.Empty));
        Assert.Null(MediaDownload.TryResolve(_root, null));
        Assert.Null(MediaDownload.TryResolve(null, "tenant/a.png"));
    }

    [Fact]
    public void TryResolve_HandlesAMissingNestedDirectoryWithoutThrowing() =>
        Assert.Null(MediaDownload.TryResolve(_root, "no-such-tenant/products/id/a.png"));

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }

    /// <summary>
    /// Wave 10 review fix — an intermediate *directory* symlink inside the root used to slip past a
    /// final-component-only link check: a link under the root pointing at an outside directory made
    /// the deeper `secret.png` path look contained. The walk must resolve every component.
    /// </summary>
    [Fact]
    public void TryResolve_RefusesADirectorySymlinkThatEscapesTheRoot()
    {
        var outside = Path.Combine(Path.GetTempPath(), $"crm-media-outside-{Guid.NewGuid():N}");
        Directory.CreateDirectory(outside);
        File.WriteAllBytes(Path.Combine(outside, "secret.png"), [0x89, 0x50, 0x4E, 0x47]);

        try
        {
            Directory.CreateDirectory(Path.Combine(_root, "tenant"));
            Directory.CreateSymbolicLink(Path.Combine(_root, "tenant", "link"), outside);

            Assert.Null(MediaDownload.TryResolve(_root, "tenant/link/secret.png"));
        }
        finally
        {
            Directory.Delete(outside, recursive: true);
        }
    }

    [Fact]
    public void TryResolve_RefusesAFileSymlinkThatEscapesTheRoot()
    {
        var outside = Path.Combine(Path.GetTempPath(), $"crm-media-outside-{Guid.NewGuid():N}");
        Directory.CreateDirectory(outside);
        var outsideFile = Path.Combine(outside, "secret.png");
        File.WriteAllBytes(outsideFile, [0x89, 0x50, 0x4E, 0x47]);

        try
        {
            Directory.CreateDirectory(Path.Combine(_root, "tenant"));
            File.CreateSymbolicLink(Path.Combine(_root, "tenant", "linked.png"), outsideFile);

            Assert.Null(MediaDownload.TryResolve(_root, "tenant/linked.png"));
        }
        finally
        {
            Directory.Delete(outside, recursive: true);
        }
    }

    /// <summary>A link that stays inside the root is legitimate and must still resolve.</summary>
    [Fact]
    public void TryResolve_FollowsASymlinkThatStaysInsideTheRoot()
    {
        var relative = WriteFile("tenant/real.png");
        File.CreateSymbolicLink(Path.Combine(_root, "tenant", "alias.png").Replace('/', Path.DirectorySeparatorChar),
            Path.Combine(_root, relative.Replace('/', Path.DirectorySeparatorChar)));

        var target = MediaDownload.TryResolve(_root, "tenant/alias.png");

        Assert.NotNull(target);
        Assert.Equal("image/png", target!.ContentType);
        // The name follows the file that is actually served (the link target), never the alias.
        Assert.Equal("real.png", target.DownloadFileName);
    }

    private string WriteFile(string relativePath)
    {
        var absolute = Path.Combine(_root, relativePath.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(absolute)!);
        File.WriteAllBytes(absolute, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

        return relativePath;
    }
}
