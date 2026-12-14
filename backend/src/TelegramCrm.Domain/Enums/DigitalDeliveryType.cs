namespace TelegramCrm.Domain.Enums;

/// <summary>How a product's digital goods are handed to the buyer after payment (v0.6.0 §2.6, §3.1).</summary>
public enum DigitalDeliveryType
{
    /// <summary>Digital delivery is off for this product.</summary>
    None = 0,

    /// <summary>One unique code per purchased unit, claimed from the product's code pool.</summary>
    CodePool = 1,

    /// <summary>The same static text is handed to every buyer (licence key template, instructions…).</summary>
    StaticContent = 2,

    /// <summary>A single uploaded file is handed to every buyer through a short-lived download token.</summary>
    FileAsset = 3,
}
