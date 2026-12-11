using TelegramCrm.Application.Orders;

namespace TelegramCrm.UnitTests.Orders;

/// <summary>
/// Shape rules of the two v0.3.0-c batch requests (contract §2.3/§2.4): 1..50 ids counted <em>after</em>
/// de-duplication, and a bounded note. These run without a database because the boundary is validation-only —
/// the per-order outcomes are exercised against the real host in
/// <c>V030cOrdersBulkAndPrintTests</c>.
/// </summary>
public sealed class OrderBulkRequestValidatorTests
{
    private readonly BulkOrderStatusRequestValidator _bulk = new();
    private readonly OrderPrintDataRequestValidator _print = new();

    [Fact]
    public void Bulk_AcceptsFiftyDistinctIds_AndRejectsFiftyOne()
    {
        Assert.True(_bulk.Validate(BulkRequest(50)).IsValid);
        Assert.False(_bulk.Validate(BulkRequest(51)).IsValid);
    }

    [Fact]
    public void Bulk_CountsAfterDeduplication()
    {
        // 51 entries that collapse to one id are one order, not fifty-one.
        var id = Guid.NewGuid();
        var duplicated = new BulkOrderStatusRequest(Enumerable.Repeat(id, 51).ToArray(), "Confirmed");

        Assert.True(_bulk.Validate(duplicated).IsValid);
    }

    [Fact]
    public void Bulk_RejectsMissingIdsAndBlankStatus()
    {
        Assert.False(_bulk.Validate(new BulkOrderStatusRequest(Array.Empty<Guid>(), "Confirmed")).IsValid);
        Assert.False(_bulk.Validate(new BulkOrderStatusRequest(null!, "Confirmed")).IsValid);
        Assert.False(_bulk.Validate(new BulkOrderStatusRequest([Guid.NewGuid()], " ")).IsValid);
    }

    [Fact]
    public void Bulk_RejectsANoteBeyondFiveHundredCharacters()
    {
        var ok = new BulkOrderStatusRequest([Guid.NewGuid()], "Confirmed", new string('ی', 500));
        var tooLong = new BulkOrderStatusRequest([Guid.NewGuid()], "Confirmed", new string('ی', 501));

        Assert.True(_bulk.Validate(ok).IsValid);
        Assert.False(_bulk.Validate(tooLong).IsValid);
    }

    [Fact]
    public void Print_AcceptsFiftyDistinctIds_AndRejectsFiftyOne()
    {
        Assert.True(_print.Validate(new OrderPrintDataRequest(Ids(50))).IsValid);
        Assert.False(_print.Validate(new OrderPrintDataRequest(Ids(51))).IsValid);
        Assert.False(_print.Validate(new OrderPrintDataRequest(Array.Empty<Guid>())).IsValid);
    }

    private static BulkOrderStatusRequest BulkRequest(int count) =>
        new(Ids(count), "Confirmed");

    private static Guid[] Ids(int count) =>
        Enumerable.Range(0, count).Select(_ => Guid.NewGuid()).ToArray();
}
