using QuestPDF.Drawing;
using QuestPDF.Infrastructure;

namespace TelegramCrm.Application.Print;

/// <summary>
/// Registers the print documents' typeface from the assembly's embedded resources (ADR-0022 §3).
/// </summary>
/// <remarks>
/// <para>
/// Vazirmatn (SIL OFL 1.1, see <c>Print/Resources/OFL-Vazirmatn.txt</c>) is the one font both the HTML and
/// the PDF documents ask for; it is embedded so a PDF never depends on what the host happens to have
/// installed. Nothing is written to disk and no working-directory path is resolved — the streams come
/// straight out of the assembly, which is what keeps the rendered bytes identical on a developer laptop,
/// in CI and in the container.
/// </para>
/// <para>
/// Registration is done once per process, and a failure (typically the QuestPDF native library missing
/// from the runtime image) is <em>captured</em> instead of thrown: a deployment without the native bits
/// must still boot, serve HTML documents and answer <c>422 print_pdf_unavailable</c> on the PDF route.
/// </para>
/// </remarks>
public static class PrintFonts
{
    /// <summary>The family name every print document asks Skia for.</summary>
    public const string Family = "Vazirmatn";

    private static readonly string[] _faces = ["Vazirmatn-Regular.ttf", "Vazirmatn-Bold.ttf"];

    private static readonly Lazy<Exception?> _registration = new(
        RegisterCore,
        LazyThreadSafetyMode.ExecutionAndPublication);

    /// <summary>
    /// Registers the embedded faces. Safe to call more than once; never throws.
    /// </summary>
    /// <returns><c>true</c> when the native stack and both faces are available.</returns>
    public static bool Register() => Failure is null;

    /// <summary>The failure captured at registration, or <c>null</c> when the PDF stack is usable.</summary>
    public static Exception? Failure => _registration.Value;

    /// <summary>Called by the renderer: rethrows the captured registration failure.</summary>
    internal static void EnsureAvailable()
    {
        if (Failure is { } failure)
        {
            throw new PrintFontUnavailableException(failure);
        }
    }

    private static Exception? RegisterCore()
    {
        try
        {
            // The licence is a self-declaration with no key and no activation (ADR-0022 §3): declaring it at
            // the single choke point every render passes through means a worker, a CLI or a test host cannot
            // forget it. Program.cs declares it as well — it is the composition root the ADR names.
            QuestPDF.Settings.License = LicenseType.Community;

            var assembly = typeof(PrintFonts).Assembly;
            var resources = assembly.GetManifestResourceNames();

            foreach (var face in _faces)
            {
                var name = resources.SingleOrDefault(
                    resource => resource.EndsWith(face, StringComparison.Ordinal));

                if (name is null)
                {
                    return new InvalidOperationException($"Embedded print font '{face}' is missing.");
                }

                using var stream = assembly.GetManifestResourceStream(name)
                    ?? throw new InvalidOperationException($"Embedded print font '{name}' could not be opened.");

                // Parsing the face goes through Skia, so a missing libquestpdf_skia.so fails here rather
                // than on the first merchant request that asks for a PDF.
                FontManager.RegisterFontFromStream(stream);
            }

            return null;
        }
        catch (Exception exception)
        {
            return exception;
        }
    }
}

/// <summary>The PDF engine could not be loaded in this process; the API maps it to <c>print_pdf_unavailable</c>.</summary>
internal sealed class PrintFontUnavailableException : Exception
{
    public PrintFontUnavailableException(Exception inner)
        : base("The PDF typeface or the QuestPDF native library could not be loaded.", inner)
    {
    }
}
