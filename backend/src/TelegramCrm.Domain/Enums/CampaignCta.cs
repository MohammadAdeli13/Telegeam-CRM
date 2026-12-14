namespace TelegramCrm.Domain.Enums;

/// <summary>
/// The optional link button under a campaign message (v0.6.0-contract §2.9). <see cref="Product"/> requires
/// <c>CtaProductId</c> (checked by <c>CK_MerchantCampaigns_Audience</c>); the URL itself is always composed by
/// <c>MiniAppLinkBuilder</c> — never by concatenating <c>t.me/</c> here.
/// </summary>
public enum CampaignCta
{
    /// <summary>No link button; the message still carries the mandatory opt-out button.</summary>
    None = 0,

    /// <summary>Button opens the shop's storefront.</summary>
    Storefront = 1,

    /// <summary>Button opens one product page.</summary>
    Product = 2,
}
