using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Shared HTTP + DB plumbing for the v0.7.0 ProductVariants proofs (contract §7). Everything drives the real
/// HTTP surface; DB reads go through the factory's scoped <see cref="CrmDbContext"/> under a system-tenant scope.
/// </summary>
internal static class V070VariantTestSupport
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal static async Task<HttpClient> CreateCustomerAsync(CrmApiFactory factory, long telegramUserId)
    {
        var client = factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) }).ConfigureAwait(false);
        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<JsonElement>(Json).ConfigureAwait(false);
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", auth.GetProperty("accessToken").GetString());
        return client;
    }

    internal sealed record CreatedVariant(Guid Id, string Label);

    /// <summary>Creates one active variant through the merchant API and returns its id/label.</summary>
    internal static async Task<CreatedVariant> CreateVariantAsync(
        MerchantTestClient merchant,
        Guid productId,
        decimal price,
        int stock,
        string? label = null,
        string? sku = null,
        decimal? costPrice = null,
        decimal? compareAtPrice = null,
        object[]? options = null)
    {
        using var response = await CreateVariantRawAsync(
            merchant, productId, price, stock, label, sku, costPrice, compareAtPrice, options).ConfigureAwait(false);
        var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Variant create failed ({(int)response.StatusCode}): {text}");
        var body = V070VariantTestSupport.Parse(text);
        return new CreatedVariant(
            body.GetProperty("id").GetGuid(),
            body.GetProperty("label").GetString() ?? string.Empty);
    }

    internal static Task<HttpResponseMessage> CreateVariantRawAsync(
        MerchantTestClient merchant,
        Guid productId,
        decimal price,
        int stock,
        string? label = null,
        string? sku = null,
        decimal? costPrice = null,
        decimal? compareAtPrice = null,
        object[]? options = null)
    {
        return merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            new
            {
                price,
                stock,
                // The service refuses a label-less, option-less variant (variant_label_required); fixtures
                // that do not care about the exact wording get a generated one.
                label = label ?? (options is null ? $"variant-{Guid.NewGuid():N}"[..20] : null),
                sku,
                costPrice,
                compareAtPrice,
                options,
            });
    }

    internal static Task<HttpResponseMessage> PatchVariantRawAsync(
        MerchantTestClient merchant,
        Guid productId,
        Guid variantId,
        object body)
    {
        return merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variantId}", UriKind.Relative),
            body);
    }

    /// <summary>Places a single-line order; returns the status and the raw body text for reuse.</summary>
    internal static async Task<(HttpStatusCode Status, string Body)> PlaceOrderAsync(
        HttpClient customer,
        string slug,
        Guid productId,
        int quantity,
        Guid? variantId,
        Guid addressId,
        string? idempotencyKey = null,
        string? paymentMethod = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{slug}/orders")
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity, variantId } },
                phone = StorefrontOrderTestData.BuyerPhone,
                addressId,
                paymentMethod,
            }),
        };
        request.Headers.Add("Idempotency-Key", idempotencyKey ?? Guid.NewGuid().ToString("N"));
        using var response = await customer.SendAsync(request).ConfigureAwait(false);
        return (response.StatusCode, await response.Content.ReadAsStringAsync().ConfigureAwait(false));
    }

    internal static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(Json).ConfigureAwait(false);
        return body.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    internal static JsonElement Parse(string body) => JsonSerializer.Deserialize<JsonElement>(body);

    internal static async Task<int> VariantStockAsync(CrmApiFactory factory, Guid tenantId, Guid variantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.ProductVariants
            .Where(v => v.Id == variantId)
            .Select(v => v.Stock)
            .FirstAsync().ConfigureAwait(false);
    }

    internal static async Task<IReadOnlyList<(int Delta, int StockAfter, string Source)>> VariantLedgerAsync(
        CrmApiFactory factory, Guid tenantId, Guid variantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.StockMovements
            .Where(m => m.VariantId == variantId)
            .OrderBy(m => m.CreatedAt)
            .Select(m => new ValueTuple<int, int, string>(m.Delta, m.StockAfter, m.Source.ToString()))
            .ToListAsync().ConfigureAwait(false);
    }

    internal static async Task SetLowStockThresholdAsync(CrmApiFactory factory, Guid tenantId, int threshold)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.FirstAsync(t => t.Id == tenantId).ConfigureAwait(false);
        tenant.LowStockThreshold = threshold;
        await db.SaveChangesAsync().ConfigureAwait(false);
    }

    internal static async Task<int> OutboxCountAsync(CrmApiFactory factory, Guid tenantId, string type)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages.CountAsync(m => m.Type == type).ConfigureAwait(false);
    }

    internal static async Task<IReadOnlyList<JsonElement>> OutboxPayloadsAsync(
        CrmApiFactory factory, Guid tenantId, string type)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var payloads = await db.OutboxMessages
            .Where(m => m.Type == type)
            .OrderBy(m => m.CreatedAt)
            .Select(m => m.Payload)
            .ToListAsync().ConfigureAwait(false);
        return payloads
            .Select(p => JsonSerializer.Deserialize<JsonElement>(p))
            .ToList();
    }

    internal static Task<HttpResponseMessage> SubscribeBackInStockAsync(
        HttpClient customer, string slug, Guid productId, Guid? variantId)
    {
        var query = variantId is { } id ? $"?variantId={id}" : string.Empty;
        return customer.PostAsync(
            new Uri($"/api/v1/storefront/{slug}/products/{productId}/back-in-stock{query}", UriKind.Relative),
            null);
    }

    internal static async Task<int> PendingSubscriptionCountAsync(
        CrmApiFactory factory, Guid tenantId, Guid productId, Guid? variantId)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.BackInStockSubscriptions.CountAsync(
            s => s.ProductId == productId && s.VariantId == variantId && s.NotifiedAtUtc == null)
            .ConfigureAwait(false);
    }

    /// <summary>Sets a variant's stored price directly (currency-overflow fixture; the API validator caps prices).</summary>
    internal static async Task SetVariantPriceInDbAsync(CrmApiFactory factory, Guid tenantId, Guid variantId, decimal price)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var variant = await db.ProductVariants.FirstAsync(v => v.Id == variantId).ConfigureAwait(false);
        variant.Price = price;
        await db.SaveChangesAsync().ConfigureAwait(false);
    }
}
