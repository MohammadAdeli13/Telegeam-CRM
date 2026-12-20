using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Delivery ledger mapping (v0.6.0 §2.8, migration <c>AddV060DigitalDelivery</c>). <c>UX_OrderDigitalDeliveries_TenantOrderItem</c>
/// is the idempotency contract: a retried dispatch inserts nothing because the row already exists.
/// </summary>
public sealed class OrderDigitalDeliveryConfiguration : IEntityTypeConfiguration<OrderDigitalDelivery>
{
    public void Configure(EntityTypeBuilder<OrderDigitalDelivery> builder)
    {
        EntityMapping.MapBase(builder, "OrderDigitalDeliveries");

        builder.Property(e => e.TenantId).IsRequired();

        builder.Property(e => e.VariantId);

        builder.Property(e => e.DeliveryType).IsRequired().HasConversion<int>();

        builder.Property(e => e.Status)
            .IsRequired()
            .HasConversion<int>()
            .HasDefaultValue(DigitalDeliveryStatus.Pending);

        builder.Property(e => e.DeliveredItemsJson)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue("[]");

        builder.Property(e => e.DeliveryNoteSnapshot).HasMaxLength(1000);

        builder.Property(e => e.FileStoragePath).HasMaxLength(512);

        builder.Property(e => e.FileName).HasMaxLength(260);

        builder.Property(e => e.FileContentType).HasMaxLength(128);

        builder.Property(e => e.AttemptCount).IsRequired().HasDefaultValue(0);

        builder.Property(e => e.FailureReason).HasMaxLength(200);

        builder.HasIndex(e => new { e.TenantId, e.OrderItemId })
            .IsUnique()
            .HasDatabaseName("UX_OrderDigitalDeliveries_TenantOrderItem");

        // Worker/retry sweep: "what still needs attention in this tenant".
        builder.HasIndex(e => new { e.TenantId, e.Status, e.CreatedAt })
            .HasDatabaseName("IX_OrderDigitalDeliveries_TenantStatus");

        // Buyer order detail reads every delivery of one order.
        builder.HasIndex(e => new { e.TenantId, e.OrderId })
            .HasDatabaseName("IX_OrderDigitalDeliveries_TenantOrder");

        builder.HasIndex(e => e.TenantId)
            .HasDatabaseName("IX_OrderDigitalDeliveries_TenantId");

        builder.HasOne(e => e.Order)
            .WithMany()
            .HasForeignKey(e => e.OrderId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<OrderItem>()
            .WithMany()
            .HasForeignKey(e => e.OrderItemId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<Product>()
            .WithMany()
            .HasForeignKey(e => e.ProductId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne(e => e.Variant)
            .WithMany()
            .HasForeignKey(e => e.VariantId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
