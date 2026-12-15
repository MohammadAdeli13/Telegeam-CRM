namespace TelegramCrm.Application.Abstractions;

/// <summary>
/// The Bot API <c>parse_mode</c> of an outbound message, as this codebase needs it (v0.4.1-contract §A.6).
/// </summary>
/// <remarks>
/// Deliberately an enum rather than a string: a caption that is HTML and a caption that is plain text are different
/// contracts, and a typo in a string parse mode is a runtime 400 from Telegram instead of a compile error. Only the two
/// modes this application actually sends are modelled — Markdown is never used, so a merchant's «_» or «*» cannot
/// italicise or eat the rest of a caption.
/// </remarks>
public enum TelegramParseMode
{
    /// <summary>No <c>parse_mode</c> is sent: the text is delivered verbatim, markup characters included.</summary>
    None = 0,

    /// <summary>
    /// <c>parse_mode=HTML</c>. The text must be a well-formed, fully escaped fragment
    /// (see <c>ChannelCaptionMarkup.HasWellFormedMarkup</c>) or the Bot API rejects the whole message.
    /// </summary>
    Html = 1,
}
