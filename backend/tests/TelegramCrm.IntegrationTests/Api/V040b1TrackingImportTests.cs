using System.Net;
using System.Text;
using System.Text.Json;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.5): CSV/XLSX tracking import — preview, partial apply, atomic rejection, the row
/// classification, the file limits, and the tenant-local resolution of a duplicated order number.
/// </summary>
/// <remarks>
/// The file is always built in the test and sent as a real multipart upload, and every applied change is read back
/// from the single-order endpoint. An import that reports «applied» but also writes a status-history row, a stock
/// movement or an outbox event would break the «tracking edits are not lifecycle events» rule of the contract, so
/// the ledger is asserted to stay empty.
/// </remarks>
public sealed class V040b1TrackingImportTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V040b1TrackingImportTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task Csv_PreviewThenApply_SetsCarrierAndCode_WithoutTouchingTheLifecycle()
    {
        var merchant = await ArrangeAsync(8301, 8302);
        var file = V040TestSupport.Csv("8301,TRK-8301,Post\r\n8302,TRK-8302,Mahex\r\n");

        using var preview = await V040TestSupport.PostImportAsync(merchant, file, path: "tracking-import/preview");
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);

        var peek = await V040TestSupport.ReadJsonAsync(preview);
        Assert.Equal("partial", peek.GetProperty("mode").GetString());
        var counts = peek.GetProperty("counts");
        Assert.Equal(2, counts.GetProperty("total").GetInt32());
        Assert.Equal(2, counts.GetProperty("matched").GetInt32());
        Assert.Equal(0, counts.GetProperty("notFound").GetInt32());
        Assert.Equal(0, counts.GetProperty("invalid").GetInt32());
        Assert.Equal(0, counts.GetProperty("duplicate").GetInt32());

        foreach (var row in peek.GetProperty("rows").EnumerateArray())
        {
            Assert.True(row.GetProperty("match").GetBoolean());
            Assert.Equal("Shipped", row.GetProperty("currentStatus").GetString());
            Assert.Equal(JsonValueKind.Null, row.GetProperty("errorCode").ValueKind);
        }

        // A preview writes nothing at all.
        Assert.Null(await TrackingOfAsync(merchant, 8301));

        using var apply = await V040TestSupport.PostImportAsync(merchant, file, idempotencyKey: "v040-import-csv");
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);

        var result = await V040TestSupport.ReadJsonAsync(apply);
        Assert.Equal(2, result.GetProperty("applied").GetInt32());
        Assert.Equal(0, result.GetProperty("rejected").GetInt32());

        Assert.Equal("TRK-8301", await TrackingOfAsync(merchant, 8301));
        Assert.Equal("Post", await CarrierOfAsync(merchant, 8301));
        Assert.Equal("TRK-8302", await TrackingOfAsync(merchant, 8302));
        Assert.Equal("Mahex", await CarrierOfAsync(merchant, 8302));

        foreach (var number in new[] { 8301, 8302 })
        {
            var orderId = await IdOfAsync(merchant, number);
            Assert.Equal("Shipped", (await V040TestSupport.GetOrderAsync(merchant, orderId))
                .GetProperty("status").GetString());

            var ledger = await V040TestSupport.CountLedgerAsync(_factory, merchant.TenantId, [orderId]);
            Assert.Equal(0, ledger.History);
            Assert.Equal(0, ledger.Movements);
            Assert.Equal(0, ledger.Outbox);
        }
    }

    [PostgresFact]
    public async Task Xlsx_PositionalRows_AreImported()
    {
        var merchant = await ArrangeAsync(8311);

        var sheet = """
            <row r="1"><c r="A1"><v>8311</v></c><c r="B1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
            """;
        var file = V040TestSupport.Xlsx(["TRK-8311", "Tipax"], sheet);

        using var response = await V040TestSupport.PostImportAsync(
            merchant, file, idempotencyKey: "v040-import-xlsx");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal(1, result.GetProperty("applied").GetInt32());
        Assert.Equal("TRK-8311", await TrackingOfAsync(merchant, 8311));
        Assert.Equal("Tipax", await CarrierOfAsync(merchant, 8311));
    }

    [PostgresFact]
    public async Task Partial_MixedFile_AppliesTheValidRowAndClassifiesTheRest()
    {
        var merchant = await ArrangeAsync(8321);
        await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 8322, OrderStatus.Pending);

        var file = V040TestSupport.Csv(
            "8321,TRK-8321,Post\r\n" +
            "8322,TRK-8322,Post\r\n" +
            "8399,TRK-8399,Post\r\n" +
            "8323,!,Post\r\n");

        using var response = await V040TestSupport.PostImportAsync(
            merchant, file, idempotencyKey: "v040-import-partial");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);

        var counts = result.GetProperty("counts");
        Assert.Equal(4, counts.GetProperty("total").GetInt32());
        Assert.Equal(2, counts.GetProperty("matched").GetInt32());
        Assert.Equal(1, counts.GetProperty("notFound").GetInt32());
        Assert.Equal(2, counts.GetProperty("invalid").GetInt32());
        Assert.Equal(0, counts.GetProperty("duplicate").GetInt32());
        Assert.Equal(1, result.GetProperty("applied").GetInt32());
        Assert.Equal(3, result.GetProperty("rejected").GetInt32());

        var rows = result.GetProperty("rows").EnumerateArray().ToList();
        Assert.Null(V040TestSupport.StringOrNull(rows[0], "errorCode"));
        Assert.Equal("order_not_shipped", rows[1].GetProperty("errorCode").GetString());
        Assert.Equal("order_not_found", rows[2].GetProperty("errorCode").GetString());
        Assert.Equal("tracking_invalid", rows[3].GetProperty("errorCode").GetString());

        Assert.Equal("TRK-8321", await TrackingOfAsync(merchant, 8321));
        Assert.Null(await TrackingOfAsync(merchant, 8322));
    }

    [PostgresFact]
    public async Task Atomic_OneInvalidRow_RejectsTheWholeFile_AndAppliesNothing()
    {
        var merchant = await ArrangeAsync(8331);
        await V040TestSupport.SeedOrderAsync(_factory, merchant.TenantId, 8332, OrderStatus.Pending);

        var file = V040TestSupport.Csv("8331,TRK-8331,Post\r\n8332,TRK-8332,Post\r\n");

        using var response = await V040TestSupport.PostImportAsync(
            merchant, file, mode: "atomic", idempotencyKey: "v040-import-atomic-reject");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("tracking_import_rejected", problem.GetProperty("code").GetString());
        Assert.Equal("atomic", problem.GetProperty("mode").GetString());
        Assert.Equal(0, problem.GetProperty("applied").GetInt32());

        Assert.Null(await TrackingOfAsync(merchant, 8331));
    }

    [PostgresFact]
    public async Task DuplicateOrderNumbers_AreFlaggedAndNeverApplied()
    {
        var merchant = await ArrangeAsync(8351);

        var file = V040TestSupport.Csv("8351,TRK-A,Post\r\n8351,TRK-B,Mahex\r\n");

        using var response = await V040TestSupport.PostImportAsync(
            merchant, file, idempotencyKey: "v040-import-duplicate");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await V040TestSupport.ReadJsonAsync(response);
        var counts = result.GetProperty("counts");
        Assert.Equal(2, counts.GetProperty("duplicate").GetInt32());
        Assert.Equal(0, counts.GetProperty("matched").GetInt32());
        Assert.Equal(0, counts.GetProperty("invalid").GetInt32());
        Assert.Equal(0, result.GetProperty("applied").GetInt32());

        Assert.All(
            result.GetProperty("rows").EnumerateArray(),
            row => Assert.Equal("duplicate_in_file", row.GetProperty("errorCode").GetString()));
        Assert.Null(await TrackingOfAsync(merchant, 8351));
    }

    [PostgresFact]
    public async Task MoreThanOneThousandRows_Is400ImportTooLarge()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        var builder = new StringBuilder();
        for (var i = 0; i < 1001; i++)
        {
            builder.Append("900").Append(i).Append(",TRK-").Append(i).Append(",Post\r\n");
        }

        using var response = await V040TestSupport.PostImportAsync(
            merchant, V040TestSupport.Csv(builder.ToString()), idempotencyKey: "v040-import-too-many-rows");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("import_too_large", problem.GetProperty("code").GetString());
        Assert.Equal(1000, problem.GetProperty("maxRows").GetInt32());
        Assert.Equal(1001, problem.GetProperty("rows").GetInt32());
    }

    [PostgresFact]
    public async Task MoreThanOneMebibyte_Is400ImportTooLarge()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        var oversized = "8361," + new string('A', 1_100_000) + ",Post\r\n";

        using var response = await V040TestSupport.PostImportAsync(
            merchant, V040TestSupport.Csv(oversized), idempotencyKey: "v040-import-too-large");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("import_too_large", problem.GetProperty("code").GetString());
        Assert.Equal(1048576, problem.GetProperty("maxBytes").GetInt32());
    }

    [PostgresFact]
    public async Task TruncatedWorkbook_Is400ImportInvalidFile()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        // A zip local-file header with no archive behind it: the OPC reader must fail as «invalid file», not 500.
        using var response = await V040TestSupport.PostImportAsync(
            merchant, [0x50, 0x4B, 0x03, 0x04, 0x00], idempotencyKey: "v040-import-broken-zip");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(
            "import_invalid_file",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task SameOrderNumberInTwoShops_ResolvesLocally_AndNeverLeaks()
    {
        var first = await ArrangeAsync(8341);
        var second = await ArrangeAsync(8341);

        using var firstImport = await V040TestSupport.PostImportAsync(
            first, V040TestSupport.Csv("8341,TRK-FIRST,Post\r\n"), idempotencyKey: "v040-import-tenant-a");
        Assert.Equal(HttpStatusCode.OK, firstImport.StatusCode);

        Assert.Equal("TRK-FIRST", await TrackingOfAsync(first, 8341));
        Assert.Null(await TrackingOfAsync(second, 8341));

        using var secondImport = await V040TestSupport.PostImportAsync(
            second, V040TestSupport.Csv("8341,TRK-SECOND,Post\r\n"), idempotencyKey: "v040-import-tenant-b");
        Assert.Equal(HttpStatusCode.OK, secondImport.StatusCode);

        Assert.Equal("TRK-FIRST", await TrackingOfAsync(first, 8341));
        Assert.Equal("TRK-SECOND", await TrackingOfAsync(second, 8341));
    }

    private async Task<MerchantTestClient> ArrangeAsync(params int[] orderNumbers)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        foreach (var number in orderNumbers)
        {
            await V040TestSupport.SeedOrderAsync(
                _factory, merchant.TenantId, number, OrderStatus.Shipped);
        }

        return merchant;
    }

    private static async Task<Guid> IdOfAsync(MerchantTestClient merchant, int orderNumber)
    {
        using var response = await merchant.Client.GetAsync(
            $"/api/v1/merchant/orders?q={orderNumber}&pageSize=10");
        var page = await V040TestSupport.ReadJsonAsync(response);
        return page.GetProperty("items").EnumerateArray().Single().GetProperty("id").GetGuid();
    }

    private static async Task<string?> TrackingOfAsync(MerchantTestClient merchant, int orderNumber) =>
        V040TestSupport.StringOrNull(
            await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, orderNumber)),
            "trackingCode");

    private static async Task<string?> CarrierOfAsync(MerchantTestClient merchant, int orderNumber) =>
        V040TestSupport.StringOrNull(
            await V040TestSupport.GetOrderAsync(merchant, await IdOfAsync(merchant, orderNumber)),
            "carrierName");

    private static long NextUser() => 9_300_000 + Interlocked.Increment(ref _userSeed);

    private static long _userSeed;
}
