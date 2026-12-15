using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

public sealed class OutboxProcessorTests
{
    // Persian copy joins a past-participle to its auxiliary with the zero-width non-joiner (U+200C), the way
    // «تحویل‌شده» is written; the escapes below make that character visible in review instead of invisible in the diff.
    [Theory]
    [InlineData("Pending", "در انتظار تأیید")]
    [InlineData("Confirmed", "تأیید\u200cشده")]
    [InlineData("Preparing", "در حال آماده‌سازی")]
    [InlineData("Shipped", "ارسال\u200cشده")]
    [InlineData("Delivered", "تحویل\u200cشده")]
    [InlineData("Cancelled", "لغو\u200cشده")]
    public void FormatOrderStatus_InPersian_TranslatesAllOrderStatuses(string status, string expected)
    {
        var label = OutboxProcessor.FormatOrderStatus(status, isPersian: true);

        Assert.Equal(expected, label);
    }

    [Fact]
    public void FormatOrderStatus_InEnglish_KeepsEnglishStatusName()
    {
        Assert.Equal("Confirmed", OutboxProcessor.FormatOrderStatus("Confirmed", isPersian: false));
    }

    // A Persian message renders Persian digits (U+06F0..U+06F9) while keeping the ASCII grouping and decimal
    // separators the Mini App uses; an English message keeps ASCII digits.
    [Theory]
    [InlineData(150000, "IRT", true, "۱۵۰,۰۰۰ تومان")]
    [InlineData(150000, "IRR", true, "۱۵۰,۰۰۰ ریال")]
    [InlineData(49.5, "USD", true, "۴۹.۵۰ دلار")]
    [InlineData(150000, "IRT", false, "150,000 Toman")]
    [InlineData(49.5, "USD", false, "49.50 Dollar")]
    [InlineData(150000, "IRR", false, "150,000 Rial")]
    [InlineData(49.5, "EUR", false, "49.50 Euro")]
    [InlineData(49.5, "EUR", true, "۴۹.۵۰ یورو")]
    public void FormatAmount_FormatsTomanRialAndForeignCurrencies(
        decimal amount,
        string currency,
        bool isPersian,
        string expected)
    {
        var formatted = OutboxProcessor.FormatAmount(amount, currency, isPersian);

        Assert.Equal(expected, formatted);
    }

    [Fact]
    public void FormatOrderLabel_UsesSequentialOrderNumberWhenPresent()
    {
        var id = Guid.Parse("abcdef12-3456-7890-abcd-ef1234567890");
        Assert.Equal("1042", OutboxProcessor.FormatOrderLabel(id, 1042));
        Assert.Equal("ABCDEF12", OutboxProcessor.FormatOrderLabel(id, 0));
    }

    [Fact]
    public void FormatTransitionReason_LocalizesSystemCodes()
    {
        Assert.Contains("مهلت", OutboxProcessor.FormatTransitionReason("payment_expired", isPersian: true)!);
        Assert.Contains("expired", OutboxProcessor.FormatTransitionReason("payment_expired", isPersian: false)!);
        Assert.Null(OutboxProcessor.FormatTransitionReason("auto_confirmed", isPersian: true));
        Assert.Equal("Custom note", OutboxProcessor.FormatTransitionReason("Custom note", isPersian: true));
    }
}
