/**
 * Pre-send preview of the channel post, split the way Telegram will render it.
 *
 * ADR-0020 §1 (BE-1) — one composer feeds the publish path, the sync path and the
 * merchant's preview: `ChannelPostCaption.BuildBody` always returns the *complete*
 * plain-text twin (`CaptionText`) with the deep link as its last line,
 * `"<label>: <deepLink>"`, and only compacts the HTML when the visible text is over
 * `MaxMediaCaptionLength`. When it compacts, the specification lines and the
 * description are sent as one follow-up text message instead of being truncated.
 *
 * So the preview does not re-compose anything: it takes the payload the server
 * computed, lifts the labelled link out of the last line, and — when the server had
 * to compact — splits the money block (title, price, optional compare-at) from the
 * remainder that lands in the second message.
 *
 * The overflow decision is the one value the payload does not carry as a flag, so it
 * is recomputed with the server's own metric: `VisibleLength` counts UTF-16 code
 * units of the *visible* text, and the only difference between the complete HTML and
 * the plain twin is the anchor suffix `": " + deepLink`. Contract request in
 * `docs/requests/2026-12-14-lane-fe-d.md`: expose `FollowUpText` on
 * `ChannelPostDto` and delete this arithmetic.
 */

/**
 * `ChannelPostCaption.VisibleLength` compared against `MaxMediaCaptionLength` (BE-1,
 * 1024 UTF-16 code units of visible text) — the one number the DTO does not expose as
 * a flag. Swapping to `ChannelPostDto.followUpText` later: pass that string to the
 * preview and drop the `limit` argument entirely.
 */
export const VISIBLE_CAPTION_LIMIT = 1024;

/**
 * `t.me/share/url?text=…` and «کپی متن» have no caption budget, and a product with no
 * media is sent as a plain message (Bot API `sendMessage` limit: 4096) instead of a
 * media caption. So the 1024 media budget only applies when the post actually carries
 * media — see `ProductShareDialog`, which chooses between this and the media limit
 * from `ChannelPostDto.images.length`. Using 1024 unconditionally made a text-only
 * product display a «ادامه در پیام بعدی» / "Second message" split that the share and
 * the text message never produce (QA review 2026-12-14 §M1, SPEC §7.2.a).
 */
export const NO_CAPTION_LIMIT = Number.POSITIVE_INFINITY;

export interface ChannelPostPreview {
  /** Lines that ride on the media: everything when the post fits, the money block when it does not. */
  captionLines: string[];
  /** Lines sent as the follow-up message; empty when the whole caption fits. */
  followUpLines: string[];
  /** Anchor text the server used — «مشاهده و خرید محصول» / "View & buy product". */
  linkLabel: string;
  /** True when Telegram will post a second message after the media. */
  hasFollowUp: boolean;
}

const EMPTY: ChannelPostPreview = { captionLines: [], followUpLines: [], linkLabel: '', hasFollowUp: false };

/**
 * @param captionText `ChannelPostDto.captionText` — the complete plain-text twin.
 * @param deepLink `ChannelPostDto.deepLink` — rendered as the last line's suffix.
 * @param compareAtPriceLabel `ChannelPostDto.compareAtPriceLabel` — decides whether the money block is 2 or 3 lines.
 * @param limit `ChannelPostCaption.VisibleLength` budget for the media caption (default 1024).
 */
export function splitCaptionForPreview(
  input: {
    captionText: string;
    deepLink: string;
    compareAtPriceLabel: string | null;
  },
  limit: number = VISIBLE_CAPTION_LIMIT,
): ChannelPostPreview {
  const { captionText, deepLink, compareAtPriceLabel } = input;
  if (!captionText) return EMPTY;

  const lines = captionText.split('\n');

  // The plain twin ends with `"<label>: <deepLink>"`. Find that line (from the end, so
  // a merchant description that happens to quote the link cannot steal it) and lift the
  // label out; the preview renders the label as an anchor instead of pasting the URL.
  let linkLabel = '';
  let bodyLines = lines;
  if (deepLink) {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index] ?? '';
      if (!line.trimEnd().endsWith(deepLink)) continue;
      linkLabel = line.slice(0, line.length - deepLink.length).replace(/[\s:]+$/, '');
      bodyLines = lines.slice(0, index);
      break;
    }
  }

  // The money block is the title, the price and — when a compare-at price exists — the
  // strike-through line. `BuildBody` writes them in that order before the sheets.
  const moneyCount = compareAtPriceLabel ? 3 : 2;
  // Visible length of the complete HTML body == plain twin minus the `": " + deepLink` suffix.
  const visibleLength = deepLink && linkLabel
    ? Math.max(0, captionText.length - (deepLink.length + 2))
    : captionText.length;
  const hasFollowUp = visibleLength > limit && bodyLines.length > moneyCount;

  return {
    captionLines: hasFollowUp ? bodyLines.slice(0, moneyCount) : bodyLines,
    followUpLines: hasFollowUp ? bodyLines.slice(moneyCount) : [],
    linkLabel,
    hasFollowUp,
  };
}
