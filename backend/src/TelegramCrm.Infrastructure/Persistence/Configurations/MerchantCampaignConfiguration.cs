using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Campaign header mapping (v0.6.0-contract §2.9, migration <c>AddV060Campaigns</c>).
/// </summary>
/// <remarks>
/// <c>IX_MerchantCampaigns_TenantStatusCreated</c> serves both readers the lane has: the rolling 24-hour quota count
/// (<c>TenantId</c> + <c>Status</c> + <c>CreatedAt</c>) and the history list (same prefix, newest first).
/// <c>CK_MerchantCampaigns_Audience</c> is the database's half of the audience rules: the API can only be as correct as
/// its last deployment, the constraint is correct on every one.
/// </remarks>
public sealed class MerchantCampaignConfiguration : IEntityTypeConfiguration<MerchantCampaign>
{
    public void Configure(EntityTypeBuilder<MerchantCampaign> builder)
    {
        EntityMapping.MapBase(builder, "MerchantCampaigns");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Title).IsRequired().HasMaxLength(MerchantCampaign.MaxTitleLength);
        builder.Property(e => e.MessageBody).IsRequired().HasMaxLength(MerchantCampaign.MaxBodyLength);

        builder.Property(e => e.AudienceType).IsRequired().HasConversion<int>().HasDefaultValue(CampaignAudience.All);
        builder.Property(e => e.CtaType).IsRequired().HasConversion<int>().HasDefaultValue(CampaignCta.None);
        builder.Property(e => e.Status).IsRequired().HasConversion<int>().HasDefaultValue(CampaignStatus.Queued);

        builder.Property(e => e.TotalMatched).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.EligibleCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.SkippedOptOutCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.SkippedBlockedCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.SentCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.FailedCount).IsRequired().HasDefaultValue(0);
        builder.Property(e => e.BlockedCount).IsRequired().HasDefaultValue(0);

        builder.Property(e => e.CreatedByUserId).IsRequired();

        builder.HasIndex(e => new { e.TenantId, e.Status, e.CreatedAt })
            .HasDatabaseName("IX_MerchantCampaigns_TenantStatusCreated");

        // §2.9: ByTag needs a tag, InactiveDays needs 1..365, a product CTA needs a product. Column-level CHECKs keep a
        // bad row out even if a future code path forgets to validate.
        builder.ToTable(t => t.HasCheckConstraint(
            "CK_MerchantCampaigns_Audience",
            $"(\"AudienceType\" <> {(int)CampaignAudience.ByTag} OR \"FilterTagId\" IS NOT NULL)"
            + $" AND (\"AudienceType\" <> {(int)CampaignAudience.InactiveDays}"
            + $" OR (\"InactiveDays\" IS NOT NULL AND \"InactiveDays\" > 0 AND \"InactiveDays\" <= {MerchantCampaign.MaxInactiveDays}))"
            + $" AND (\"CtaType\" <> {(int)CampaignCta.Product} OR \"CtaProductId\" IS NOT NULL)"));

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);

        // The tag and the product stay as historical references: deleting either must not erase what was sent.
        builder.HasOne<Tag>()
            .WithMany()
            .HasForeignKey(e => e.FilterTagId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Product>()
            .WithMany()
            .HasForeignKey(e => e.CtaProductId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<User>()
            .WithMany()
            .HasForeignKey(e => e.CreatedByUserId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
