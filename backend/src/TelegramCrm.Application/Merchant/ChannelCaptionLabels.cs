namespace TelegramCrm.Application.Merchant;

/// <summary>
/// The copy of one channel caption (v0.4.1-contract §A.2). Everything a reader sees that is not merchant data lives
/// here, so the Persian and English captions cannot drift apart and a translator has one place to look.
/// </summary>
/// <param name="SpecificationsHeading">Bold heading of the specifications quote: «مشخصات» / «Specifications».</param>
/// <param name="DescriptionHeading">Bold heading of the description quote: «توضیحات» / «Description».</param>
/// <param name="PriceHeading">Label of the selling-price line: «قیمت» / «Price».</param>
/// <param name="CompareAtHeading">Label of the struck-through price line: «قیمت پیشین» / «Previous price».</param>
/// <param name="SoldOutLabel">Replaces the price line when the product has no stock: «ناموجود» / «Sold out».</param>
/// <param name="CallToAction">Anchor text of the deep link: «مشاهده و خرید محصول» / «View &amp; buy product».</param>
/// <param name="IsRightToLeft">
/// Whether the caption is laid out right-to-left. It decides which values need bidi isolation and in which
/// direction the plain-text twin is read; it is <em>not</em> used to reorder anything.
/// </param>
/// <param name="VariantsHeading">Bold heading of the variant quote (v0.7.0 §3.1, renamed v0.8.1): «گزینه‌ها» / «Variants».</param>
/// <param name="FromPricePrefix">Prefix of a variant product's «from X» price: «از» / «from».</param>
/// <param name="InStockLabel">Bold stock-status line when the product has stock (v0.8.1): «✅ موجود» / «✅ In stock».</param>
/// <param name="OutOfStockLabel">Bold stock-status line when the product has no stock (v0.8.1): «❌ ناموجود» / «❌ Out of stock».</param>
public sealed record ChannelCaptionLabels(
    string SpecificationsHeading,
    string DescriptionHeading,
    string PriceHeading,
    string CompareAtHeading,
    string SoldOutLabel,
    string CallToAction,
    bool IsRightToLeft,
    // v0.7.0 (§3.1): the variant block heading and the «from» prefix of a variant product's «from X» price.
    // Trailing optionals keep every existing positional construction (and hash vector) source-compatible.
    string VariantsHeading = "Variants",
    string FromPricePrefix = "from",
    // v0.8.1: the bold in-stock / out-of-stock status line. Not hashed by Signature() — the hash already
    // covers IsSoldOut, so a stock flip still changes the signature.
    string InStockLabel = "In stock",
    string OutOfStockLabel = "Out of stock")
{
    /// <summary>Persian caption copy — the default language of every shop on this platform.</summary>
    public static ChannelCaptionLabels Persian { get; } = new(
        SpecificationsHeading: "مشخصات",
        DescriptionHeading: "توضیحات",
        PriceHeading: "قیمت",
        CompareAtHeading: "قیمت پیشین",
        SoldOutLabel: "ناموجود",
        CallToAction: MerchantShareService.DeepLinkLabel,
        IsRightToLeft: true,
        VariantsHeading: "گزینه‌ها",
        FromPricePrefix: "از",
        InStockLabel: "✅ موجود",
        OutOfStockLabel: "❌ ناموجود");

    /// <summary>English caption copy, for a shop whose default language is not Persian.</summary>
    public static ChannelCaptionLabels English { get; } = new(
        SpecificationsHeading: "Specifications",
        DescriptionHeading: "Description",
        PriceHeading: "Price",
        CompareAtHeading: "Previous price",
        SoldOutLabel: "Sold out",
        CallToAction: "View and buy product",
        IsRightToLeft: false,
        VariantsHeading: "Variants",
        FromPricePrefix: "from",
        InStockLabel: "✅ In stock",
        OutOfStockLabel: "❌ Out of stock");

    /// <summary>The copy for a shop's default language.</summary>
    public static ChannelCaptionLabels For(bool isPersian) => isPersian ? Persian : English;
}
