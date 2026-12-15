using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Seeds one confirmed, printable order (product, customer, snapshot fields and its item lines) for the
/// print-document suites. Everything the renderers read is fixed here, so a golden comparison stays stable.
/// </summary>
internal static class PrintDocumentSeed
{
    internal static async Task<(Guid OrderId, string ProductName)> SeedPrintableOrderAsync(
        this CrmApiFactory factory,
        Guid tenantId,
        int orderNumber,
        int lines = 1,
        string? productName = null)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var category = new Category
        {
            TenantId = tenantId,
            Name = "دسته آزمایشی",
            Slug = $"cat-{Guid.NewGuid():N}"[..16],
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Categories.Add(category);

        var name = productName ?? "کالای آزمایشی";
        var product = new Product
        {
            TenantId = tenantId,
            CategoryId = category.Id,
            Name = "کالای چاپ",
            Price = 250_000m,
            Stock = 1_000,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);

        var customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = 9_500_000 + orderNumber,
            DisplayName = "مشتری آزمایشی",
            Phone = "0912****0001",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Customers.Add(customer);

        var subtotal = 250_000m * lines;
        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customer.Id,
            OrderNumber = orderNumber,
            SubtotalAmount = subtotal,
            CouponDiscountAmount = 0m,
            ShippingAmount = 0m,
            TotalAmount = subtotal,
            Currency = "IRR",
            PaymentMethod = PaymentMethod.CardToCard,
            PaymentStatus = PaymentStatus.NotRequired,
            RecipientName = "سارا احمدی",
            RecipientPhone = "09123456789",
            ShippingProvince = "تهران",
            ShippingCity = "تهران",
            ShippingAddressSnapshot = "خیابان انقلاب، پلاک ۵",
            ShippingPostalCode = "1234567890",
            ShippingMethodNameSnapshot = "پست پیشتاز",
            Note = null,
            PlacedAt = now,
            CreatedAt = now,
            UpdatedAt = now,
        };
        order.TransitionTo(OrderStatus.Confirmed);
        db.Orders.Add(order);

        for (var i = 0; i < lines; i++)
        {
            db.OrderItems.Add(new OrderItem
            {
                TenantId = tenantId,
                OrderId = order.Id,
                ProductId = product.Id,
                ProductNameSnapshot = name,
                UnitPrice = 250_000m,
                Quantity = 1,
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        await db.SaveChangesAsync();
        return (order.Id, name);
    }
}
