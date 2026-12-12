using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Shared plumbing for the v0.4.0 lane-B1 integration tests: flag management, idempotent request helpers,
/// multipart tracking uploads, order/product seeding and the write-ledger counters.
/// </summary>
/// <remarks>
/// Order shaping still has to go through the real <see cref="CrmDbContext"/> (the public API cannot choose an
/// order number, a creation instant or a carrier), exactly like <c>V030cOrdersBulkAndPrintTests</c> does. Every
/// assertion, however, is taken over HTTP or from the database afterwards, never from the response alone.
/// </remarks>
internal static class V040TestSupport
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal static async Task<HttpResponseMessage> PutFlagsAsync(
        MerchantTestClient merchant,
        IReadOnlyDictionary<string, bool> flags) =>
        await merchant.Client.PutAsJsonAsync(
            new Uri("/api/v1/merchant/features", UriKind.Relative),
            new { flags });

    internal static async Task EnableFlagsAsync(MerchantTestClient merchant, params string[] keys)
    {
        var flags = keys.ToDictionary(k => k, _ => true, StringComparer.Ordinal);
        using var response = await PutFlagsAsync(merchant, flags);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    /// <summary>
    /// Turns the given flags off on a merchant that starts with every flag on.
    /// </summary>
    /// <remarks>
    /// Since v0.5.0 a new shop is created with the whole flag set enabled, so «never wrote a flag» is no longer a
    /// way to reach a disabled state. Dependencies still apply and are validated against the resulting map, so a
    /// caller disabling <c>channel.ingestion</c> must also disable <c>channel.publishing</c> and
    /// <c>channel.captionSync</c>; disabling only the leaf is a <c>400 feature_dependency_unmet</c>.
    /// </remarks>
    internal static async Task DisableFlagsAsync(MerchantTestClient merchant, params string[] keys)
    {
        var flags = keys.ToDictionary(k => k, _ => false, StringComparer.Ordinal);
        using var response = await PutFlagsAsync(merchant, flags);
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"disabling flags failed: {await DescribeAsync(response)}");
    }

    internal static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

    internal static async Task<string> DescribeAsync(HttpResponseMessage response) =>
        $"{(int)response.StatusCode} {response.StatusCode}: {await response.Content.ReadAsStringAsync()}";

    internal static Task<HttpResponseMessage> PostBulkStatusAsync(
        MerchantTestClient merchant,
        object body,
        string? idempotencyKey = null) =>
        SendAsync(
            merchant,
            HttpMethod.Post,
            "/api/v1/merchant/orders/bulk-status",
            JsonContent.Create(body, options: Json),
            idempotencyKey);

    internal static Task<HttpResponseMessage> PostBulkPreviewAsync(MerchantTestClient merchant, object body) =>
        SendAsync(
            merchant,
            HttpMethod.Post,
            "/api/v1/merchant/orders/bulk-status/preview",
            JsonContent.Create(body));

    internal static Task<HttpResponseMessage> PostImportAsync(
        MerchantTestClient merchant,
        byte[] file,
        string? mode = null,
        string? idempotencyKey = null,
        string path = "tracking-import")
    {
        var form = new MultipartFormDataContent();
        var part = new ByteArrayContent(file);
        part.Headers.ContentType = new MediaTypeHeaderValue("text/csv");
        form.Add(part, "file", "tracking.csv");

        var uri = mode is null ? $"/api/v1/merchant/orders/{path}" : $"/api/v1/merchant/orders/{path}?mode={mode}";
        return SendAsync(merchant, HttpMethod.Post, uri, form, idempotencyKey);
    }

    internal static Task<HttpResponseMessage> PatchTrackingAsync(
        MerchantTestClient merchant,
        Guid orderId,
        object body) =>
        SendAsync(
            merchant,
            HttpMethod.Patch,
            $"/api/v1/merchant/orders/{orderId}/tracking",
            JsonContent.Create(body));

    internal static async Task<HttpResponseMessage> SendAsync(
        MerchantTestClient merchant,
        HttpMethod method,
        string uri,
        HttpContent? content = null,
        string? idempotencyKey = null)
    {
        using var request = new HttpRequestMessage(method, new Uri(uri, UriKind.Relative)) { Content = content };

        if (idempotencyKey is not null)
        {
            request.Headers.TryAddWithoutValidation("Idempotency-Key", idempotencyKey);
        }

        return await merchant.Client.SendAsync(request);
    }

    internal static byte[] Csv(string text) => new UTF8Encoding(false).GetBytes(text);

    /// <summary>Builds a one-sheet XLSX with shared strings and numeric cells, as Excel writes them.</summary>
    internal static byte[] Xlsx(string[] shared, string sheetRows)
    {
        const string main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

        using var buffer = new MemoryStream();
        using (var archive = new System.IO.Compression.ZipArchive(
                   buffer,
                   System.IO.Compression.ZipArchiveMode.Create,
                   leaveOpen: true))
        {
            Write(
                archive,
                "xl/sharedStrings.xml",
                $"""<sst xmlns="{main}">{string.Concat(shared.Select(s => $"<si><t>{s}</t></si>"))}</sst>""");
            Write(
                archive,
                "xl/worksheets/sheet1.xml",
                $"""<worksheet xmlns="{main}"><sheetData>{sheetRows}</sheetData></worksheet>""");
        }

        return buffer.ToArray();
    }

    private static void Write(System.IO.Compression.ZipArchive archive, string path, string content)
    {
        var entry = archive.CreateEntry(path);
        using var stream = entry.Open();
        using var writer = new StreamWriter(stream, new UTF8Encoding(false));
        writer.Write(content);
    }

    internal static async Task<Guid> SeedProductAsync(
        CrmApiFactory factory,
        Guid tenantId,
        string name,
        int stock,
        decimal price = 50m)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var category = new Category
        {
            TenantId = tenantId,
            Name = "v0.4.0 fixture",
            Slug = $"v040-{Guid.NewGuid():N}"[..20],
            CreatedAt = now,
            UpdatedAt = now,
        };

        var product = new Product
        {
            TenantId = tenantId,
            CategoryId = category.Id,
            Name = name,
            Price = price,
            Stock = stock,
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Categories.Add(category);
        db.Products.Add(product);

        await db.SaveChangesAsync();
        return product.Id;
    }

    internal static async Task<Guid> SeedOrderAsync(
        CrmApiFactory factory,
        Guid tenantId,
        int orderNumber,
        OrderStatus status,
        PaymentMethod paymentMethod = PaymentMethod.CardToCard,
        string? carrier = null,
        string? trackingCode = null,
        IReadOnlyList<SeedLine>? lines = null,
        DateTimeOffset? placedAt = null)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var placed = placedAt ?? now;
        var customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = Random.Shared.NextInt64(10_000_000, 900_000_000),
            DisplayName = "مشتری آزمایشی",
            CreatedAt = now,
            UpdatedAt = now,
        };

        var subtotal = (lines ?? []).Sum(line => line.UnitPrice * line.Quantity);
        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customer.Id,
            OrderNumber = orderNumber,
            SubtotalAmount = subtotal,
            TotalAmount = subtotal,
            Currency = "IRR",
            PaymentMethod = paymentMethod,
            PaymentStatus = PaymentStatus.NotRequired,
            CarrierName = carrier,
            TrackingCode = trackingCode,
            PlacedAt = placed,
            CreatedAt = placed,
            UpdatedAt = placed,
        };

        var path = status switch
        {
            OrderStatus.Pending => Array.Empty<OrderStatus>(),
            OrderStatus.Confirmed => [OrderStatus.Confirmed],
            OrderStatus.Preparing => [OrderStatus.Confirmed, OrderStatus.Preparing],
            OrderStatus.Shipped => [OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped],
            OrderStatus.Delivered =>
                [OrderStatus.Confirmed, OrderStatus.Preparing, OrderStatus.Shipped, OrderStatus.Delivered],
            OrderStatus.Cancelled => [OrderStatus.Cancelled],
            _ => throw new ArgumentOutOfRangeException(nameof(status), status, null),
        };

        foreach (var step in path)
        {
            order.TransitionTo(step);
        }

        Assert.Equal(status, order.Status);

        db.Customers.Add(customer);
        db.Orders.Add(order);

        foreach (var line in lines ?? [])
        {
            db.OrderItems.Add(new OrderItem
            {
                TenantId = tenantId,
                OrderId = order.Id,
                ProductId = line.ProductId,
                ProductNameSnapshot = line.Name,
                UnitPrice = line.UnitPrice,
                Quantity = line.Quantity,
                CreatedAt = placed,
                UpdatedAt = placed,
            });
        }

        await db.SaveChangesAsync();
        return order.Id;
    }

    internal static async Task<int> StockOfAsync(MerchantTestClient merchant, Guid productId)
    {
        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), Json);
        return product.GetProperty("stock").GetInt32();
    }

    /// <summary>
    /// Counts the write ledger of the given orders: append-only history rows, stock movements and
    /// <c>order.status_changed</c> outbox rows (the outbox worker is disabled in tests).
    /// </summary>
    internal static async Task<LedgerCounts> CountLedgerAsync(
        CrmApiFactory factory,
        Guid tenantId,
        IReadOnlyCollection<Guid> orderIds)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var history = await db.OrderStatusHistories
            .CountAsync(row => orderIds.Contains(row.OrderId));
        var movements = await db.StockMovements
            .CountAsync(row => row.OrderId != null && orderIds.Contains(row.OrderId.Value));

        var payloads = await db.OutboxMessages
            .Where(message => message.Type == OutboxEventTypes.OrderStatusChanged)
            .Select(message => message.Payload)
            .ToListAsync();

        var needles = orderIds.Select(id => id.ToString()).ToList();
        var outbox = payloads.Count(payload => needles.Exists(n => payload.Contains(n, StringComparison.Ordinal)));

        return new LedgerCounts(history, movements, outbox);
    }

    /// <summary>Reads one order's detail over HTTP, failing loudly (with the body) when it is not 200.</summary>
    internal static async Task<JsonElement> GetOrderAsync(MerchantTestClient merchant, Guid orderId)
    {
        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders/{orderId}", UriKind.Relative));

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Order {orderId} could not be read: {await DescribeAsync(response)}");

        return await ReadJsonAsync(response);
    }

    internal static int Count(JsonElement page) => page.GetProperty("total").GetInt32();

    internal static IReadOnlyList<int> OrderNumbers(JsonElement page) =>
        page.GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("orderNumber").GetInt32())
            .ToList();

    internal static string? StringOrNull(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind is not JsonValueKind.Null
            ? value.GetString()
            : null;

    internal static int? IntOrNull(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind is not JsonValueKind.Null
            ? value.GetInt32()
            : null;
}

internal sealed record SeedLine(Guid ProductId, string Name, int Quantity, decimal UnitPrice);

internal sealed record LedgerCounts(int History, int Movements, int Outbox);
