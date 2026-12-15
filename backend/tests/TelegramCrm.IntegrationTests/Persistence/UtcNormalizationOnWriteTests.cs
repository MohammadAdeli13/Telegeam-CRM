using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Persistence;

/// <summary>
/// BE-3 hardening, requirement «Context-wide UTC guard»: the save-time normalisation is not coupon-specific.
/// These are the PostgreSQL sanity checks for two entities that are not coupons — an order's
/// <c>PlacedAt/CreatedAt/UpdatedAt</c> and an order status history row's <c>OccurredAt</c> — proving a
/// non-UTC <see cref="DateTimeOffset"/> written through the real host lands as the same instant with offset 0
/// and reads back unchanged. Before the guard, the first one throws inside <c>SaveChangesAsync</c>
/// (<c>Cannot write DateTimeOffset with Offset=03:30:00 to PostgreSQL type 'timestamp with time zone'</c>).
/// </summary>
public sealed class UtcNormalizationOnWriteTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    /// <summary>Iran has had no DST since 2022, so +03:30 is a fixed offset, not a seasonal guess.</summary>
    private static readonly TimeSpan _iran = TimeSpan.FromMinutes(210);

    [PostgresFact]
    public async Task SeedOrder_WithIranLocalPlacedAt_StoresUtcAndReadsBackToTheSameInstant()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87902001);

        var placedAtLocal = new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran);

        var orderId = await V040TestSupport.SeedOrderAsync(
            factory, merchant.TenantId, 90501, OrderStatus.Confirmed, placedAt: placedAtLocal);

        // Three DateTimeOffset columns of the same row, all handed the +03:30 value in one INSERT.
        var (placedAt, createdAt, updatedAt) = await ReadOrderTimestampsAsync(orderId);

        foreach (var stored in new[] { placedAt, createdAt, updatedAt })
        {
            Assert.Equal(TimeSpan.Zero, stored.Offset);
            Assert.Equal(placedAtLocal.UtcDateTime, stored.UtcDateTime);
            Assert.Equal(new DateTimeOffset(2026, 12, 11, 20, 30, 0, TimeSpan.Zero), stored);
        }

        // Round trip through the read path the merchant actually uses: one UTC instant on the wire.
        var detail = await V040TestSupport.GetOrderAsync(merchant, orderId);
        var wirePlacedAt = detail.GetProperty("placedAt").GetDateTimeOffset();
        Assert.Equal(TimeSpan.Zero, wirePlacedAt.Offset);
        Assert.Equal(placedAtLocal.UtcDateTime, wirePlacedAt.UtcDateTime);
    }

    [PostgresFact]
    public async Task SecondEntity_OrderStatusHistory_StoresUtcOccurredAt()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87902002);
        var orderId = await V040TestSupport.SeedOrderAsync(
            factory, merchant.TenantId, 90502, OrderStatus.Pending);

        var occurredAtLocal = new DateTimeOffset(2026, 12, 12, 8, 30, 0, _iran);

        Guid historyId;
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

            var history = new OrderStatusHistory
            {
                TenantId = merchant.TenantId,
                OrderId = orderId,
                FromStatus = null,
                ToStatus = OrderStatus.Pending,
                OccurredAt = occurredAtLocal,
                CreatedAt = occurredAtLocal,
                UpdatedAt = occurredAtLocal,
            };

            db.OrderStatusHistories.Add(history);
            await db.SaveChangesAsync();
            historyId = history.Id;
        }

        var (occurredAt, rowCreatedAt) = await ReadHistoryAsync(historyId);

        Assert.Equal(TimeSpan.Zero, occurredAt.Offset);
        Assert.Equal(occurredAtLocal.UtcDateTime, occurredAt.UtcDateTime);
        Assert.Equal(TimeSpan.Zero, rowCreatedAt.Offset);
        Assert.Equal(occurredAtLocal.UtcDateTime, rowCreatedAt.UtcDateTime);
    }

    private async Task<(DateTimeOffset PlacedAt, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt)>
        ReadOrderTimestampsAsync(Guid orderId)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT \"PlacedAt\", \"CreatedAt\", \"UpdatedAt\" FROM \"Orders\" WHERE \"Id\" = @id";
        command.Parameters.AddWithValue("id", orderId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        return (
            reader.GetFieldValue<DateTimeOffset>(0),
            reader.GetFieldValue<DateTimeOffset>(1),
            reader.GetFieldValue<DateTimeOffset>(2));
    }

    private async Task<(DateTimeOffset OccurredAt, DateTimeOffset CreatedAt)> ReadHistoryAsync(Guid historyId)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            "SELECT \"OccurredAt\", \"CreatedAt\" FROM \"OrderStatusHistories\" WHERE \"Id\" = @id";
        command.Parameters.AddWithValue("id", historyId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        return (reader.GetFieldValue<DateTimeOffset>(0), reader.GetFieldValue<DateTimeOffset>(1));
    }
}
