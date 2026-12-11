using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

public sealed class CouponConfiguration : IEntityTypeConfiguration<Coupon>
{
    public void Configure(EntityTypeBuilder<Coupon> builder)
    {
        EntityMapping.MapBase(builder, "Coupons");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Code).IsRequired().HasMaxLength(32);
        builder.Property(e => e.Type).IsRequired().HasConversion<string>().HasMaxLength(16);
        builder.Property(e => e.Value).HasPrecision(18, 2).IsRequired();
        builder.Property(e => e.MinOrderAmount).HasPrecision(18, 2);
        builder.Property(e => e.MaxDiscountAmount).HasPrecision(18, 2);
        builder.Property(e => e.UsageLimit);
        builder.Property(e => e.UsedCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.IsActive).IsRequired().HasDefaultValue(true);
        builder.Property(e => e.AllowOnDiscountedProducts).IsRequired().HasDefaultValue(true);
        builder.Property(e => e.ApplicableTagId);

        // A deleted tag must not delete or invalidate historical coupons: the restriction simply
        // disappears (ON DELETE SET NULL), matching the column's nullable "every customer" meaning.
        builder.HasOne<Tag>()
            .WithMany()
            .HasForeignKey(e => e.ApplicableTagId)
            .HasConstraintName("FK_Coupons_Tags_ApplicableTagId")
            .OnDelete(DeleteBehavior.SetNull);

        builder.HasIndex(e => new { e.TenantId, e.ApplicableTagId })
            .HasDatabaseName("IX_Coupons_TenantId_ApplicableTagId");

        builder.HasIndex(e => new { e.TenantId, e.Code })
            .IsUnique()
            .HasDatabaseName("UX_Coupons_TenantId_Code");
        builder.HasIndex(e => new { e.TenantId, e.IsActive });

        builder.ToTable(t =>
        {
            t.HasCheckConstraint("CK_Coupons_Type", "\"Type\" IN ('Percent','Fixed')");
            t.HasCheckConstraint("CK_Coupons_Value", "\"Value\" > 0 AND (\"Type\" <> 'Percent' OR \"Value\" <= 100)");
            t.HasCheckConstraint("CK_Coupons_MinOrderAmount", "\"MinOrderAmount\" IS NULL OR \"MinOrderAmount\" >= 0");
            t.HasCheckConstraint("CK_Coupons_MaxDiscountAmount", "\"MaxDiscountAmount\" IS NULL OR (\"Type\" = 'Percent' AND \"MaxDiscountAmount\" > 0)");
            t.HasCheckConstraint("CK_Coupons_UsageLimit", "\"UsageLimit\" IS NULL OR \"UsageLimit\" BETWEEN 1 AND 1000000");
            t.HasCheckConstraint("CK_Coupons_UsedCount", "\"UsedCount\" >= 0 AND (\"UsageLimit\" IS NULL OR \"UsedCount\" <= \"UsageLimit\")");
            t.HasCheckConstraint("CK_Coupons_Window", "\"StartsAt\" IS NULL OR \"ExpiresAt\" IS NULL OR \"ExpiresAt\" > \"StartsAt\"");
        });
    }
}
