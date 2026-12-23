using System.Text.Json;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// The tripwire that replaced the third copy of the caption grammar.
/// </summary>
/// <remarks>
/// <para>
/// The channel fingerprint (§A.7) used to exist three times: the signer in
/// <see cref="ChannelPostCaption"/>, a hand-written mirror in <c>frontend/e2e/v040.mjs</c>, and a second
/// hand-written copy in the frontend fixtures. Copies drift silently — the v0.4.1 wave changed the field list
/// (format version, per-row <c>key</c>+<c>value</c>, sold-out label, trailing CTA) and the only thing that noticed
/// was an E2E assertion that could not say which side was wrong.
/// </para>
/// <para>
/// So the golden moved into one committed file, <c>frontend/e2e/caption-signature.vectors.json</c>, which both
/// sides read: this test recomputes every <c>expectedSignature</c> from the live implementation, and the
/// JavaScript mirror (<c>frontend/e2e/caption-signature.mjs</c>, used by <c>v040.mjs</c>) recomputes the same
/// values from the same file. A change to the recipe on either side — or a vector edited by hand instead of being
/// regenerated from the signer — turns this test red instead of quietly rotting the mirror.
/// </para>
/// <para>
/// The vectors are content models, not rendered captions: they go through <see cref="ChannelPostCaption.Compose"/>
/// (the only place a post body is composed) so the title/description are collapsed exactly as production collapses
/// them, and the hash asserted is the one <c>CaptionHash</c> would store.
/// </para>
/// </remarks>
public sealed class ChannelCaptionSignatureVectorsTests
{
    /// <summary>Minimum number of vectors the golden must carry: the cases this wave had to pin by hand.</summary>
    private const int _minimumVectorCount = 6;

    /// <summary>The CTA target of every vector. The deep link is deliberately not hashed (§A.7), so it is constant.</summary>
    private const string _deepLink = "https://t.me/jarasapp_bot/shop?startapp=shop_demo__p_abc";

    private static readonly Lazy<IReadOnlyList<SignatureVector>> _vectors = new(LoadVectors);

    /// <summary>Cached: CA1869 — one options instance for the single read this class performs.</summary>
    private static readonly JsonSerializerOptions _jsonOptions = new() { PropertyNameCaseInsensitive = true };

    public static TheoryData<string> VectorIds
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var vector in _vectors.Value)
            {
                data.Add(vector.Id);
            }

            return data;
        }
    }

    [Fact]
    public void Golden_CarriesAtLeastTheRequiredVectors_WithUniqueIds()
    {
        var vectors = _vectors.Value;

        Assert.True(
            vectors.Count >= _minimumVectorCount,
            $"Expected at least {_minimumVectorCount} signature vectors, found {vectors.Count} in '{VectorsPath}'.");

        var duplicates = vectors
            .GroupBy(vector => vector.Id, StringComparer.Ordinal)
            .Where(group => group.Count() > 1)
            .Select(group => group.Key)
            .ToList();

        Assert.True(duplicates.Count == 0, $"Duplicate vector id(s): {string.Join(", ", duplicates)}.");

        var unreplaced = vectors.Where(vector => vector.ExpectedSignature.Length != 64).Select(vector => vector.Id).ToList();
        Assert.True(
            unreplaced.Count == 0,
            $"Vector(s) {string.Join(", ", unreplaced)} must carry a 64-character hex expectedSignature generated from the signer.");
    }

    /// <summary>
    /// Recomputes one vector with the live signer. When this fails, either the signer changed (regenerate the golden
    /// deliberately, and check the JavaScript mirror in the same commit) or somebody edited the golden by hand.
    /// </summary>
    [Theory]
    [MemberData(nameof(VectorIds))]
    public void Signature_MatchesTheCommittedGolden(string id)
    {
        var vector = _vectors.Value.Single(candidate => candidate.Id == id);

        var labels = new ChannelCaptionLabels(
            ChannelCaptionLabels.Persian.SpecificationsHeading,
            ChannelCaptionLabels.Persian.DescriptionHeading,
            ChannelCaptionLabels.Persian.PriceHeading,
            ChannelCaptionLabels.Persian.CompareAtHeading,
            SoldOutLabel: vector.SoldOutLabel,
            CallToAction: vector.CtaLabel,
            IsRightToLeft: vector.RightToLeft);

        var input = new ProductCaptionInput(
            Title: vector.Title,
            PriceLabel: vector.PriceLabel,
            CompareAtLabel: vector.CompareAtLabel,
            IsSoldOut: vector.IsSoldOut,
            Specifications: CaptionSpecTestRows.From(
                vector.Specifications.Select(row => new ProductSpecificationDto(row.Key, row.Value ?? string.Empty, row.Values)),
                vector.RightToLeft),
            Description: vector.Description,
            DeepLink: _deepLink,
            Labels: labels);

        var caption = ChannelPostCaption.Compose(input, ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

        // A format bump that skipped the golden would silently stop covering the version field.
        Assert.Equal(vector.FormatVersion, caption.FormatVersion);

        // Explicit (ordinal) rather than Assert.Equal so the failure message carries the whole hash, not xUnit's
        // truncated form: a red gate must say exactly which vector drifted and by what.
        Assert.True(
            string.Equals(vector.ExpectedSignature, caption.Hash, StringComparison.Ordinal),
            $"Vector '{vector.Id}' drifted from the committed golden.{Environment.NewLine}" +
            $"  expected {vector.ExpectedSignature}{Environment.NewLine}" +
            $"  actual   {caption.Hash}{Environment.NewLine}" +
            "Either the signer changed (regenerate frontend/e2e/caption-signature.vectors.json and update the " +
            "JavaScript mirror frontend/e2e/caption-signature.mjs in the same commit) or the golden was edited by hand.");
    }

    private static string VectorsPath => Path.Combine(
        Path.GetDirectoryName(FindBackendRoot())!,
        "frontend",
        "e2e",
        "caption-signature.vectors.json");

    private static IReadOnlyList<SignatureVector> LoadVectors()
    {
        var path = VectorsPath;
        Assert.True(
            File.Exists(path),
            $"The caption-signature golden is missing at '{path}'; it is the shared contract of the C# signer and " +
            "the JavaScript mirror in frontend/e2e/caption-signature.mjs, so it must be committed.");

        var document = JsonSerializer.Deserialize<GoldenDocument>(File.ReadAllText(path), _jsonOptions);

        Assert.NotNull(document);
        Assert.NotNull(document!.Vectors);
        return document.Vectors;
    }

    /// <summary>Walks up from the test binary until it finds <c>TelegramCrm.sln</c> (the backend root).</summary>
    private static string FindBackendRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "TelegramCrm.sln")))
            {
                return directory.FullName;
            }
        }

        throw new InvalidOperationException(
            $"Could not find TelegramCrm.sln above '{AppContext.BaseDirectory}'; the caption-signature golden must " +
            "be read from a backend source checkout, not from a copied test binary.");
    }

    private sealed record GoldenDocument(IReadOnlyList<SignatureVector>? Vectors);

    /// <summary>One row of the golden: the whole content model the composer consumes plus its expected signature.</summary>
    private sealed record SignatureVector(
        string Id,
        int FormatVersion,
        string Title,
        string PriceLabel,
        string? CompareAtLabel,
        bool IsSoldOut,
        string SoldOutLabel,
        IReadOnlyList<SpecificationRow> Specifications,
        string? Description,
        string CtaLabel,
        bool RightToLeft,
        string ExpectedSignature);

    private sealed record SpecificationRow(string Key, string? Value, IReadOnlyList<string>? Values);
}
