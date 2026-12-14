using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>
/// Campaign recipient mapping (v0.6.0-contract §2.10, migration <c>AddV060Campaigns</c>).
/// </summary>
/// <remarks>
/// <para>
/// <c>IX_MerchantCampaignRecipients_StatusCampaignId</c> is <c>(Status, CampaignId, Id)</c> and deliberately <b>not</b>
/// prefixed by <c>TenantId</c>: the dispatch claim query is cross-tenant by design (fair round-robin across shops), so a
/// tenant-first index would make PostgreSQL scan every shop's pending rows to answer it. The explicit
/// <c>Status = 0</c> predicate supplies the leading column, and <c>Id</c> is the tie-breaker the claim's
/// <c>ORDER BY</c> needs.
/// </para>
/// <para>
/// <c>UX_MerchantCampaignRecipients_CampaignCustomer</c> is the idempotency guard of the whole feature: a recipient is
/// snapshotted once per campaign, and a second insert aborts the creating transaction instead of sending twice.
/// </para>
/// </remarks>
public sealed class MerchantCampaignRecipientConfiguration : IEntityTypeConfiguration<MerchantCampaignRecipient>
{
    public void Configure(EntityTypeBuilder<MerchantCampaignRecipient> builder)
    {
        EntityMapping.MapBase(builder, "MerchantCampaignRecipients");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.CampaignId).IsRequired();
        builder.Property(e => e.CustomerId).IsRequired();
        builder.Property(e => e.TelegramUserId).IsRequired();

        builder.Property(e => e.Status)
            .IsRequired()
            .HasConversion<int>()
            .HasDefaultValue(RecipientStatus.Pending);

        builder.Property(e => e.ErrorCode).HasMaxLength(MerchantCampaignRecipient.MaxErrorCodeLength);
        builder.Property(e => e.AttemptCount).IsRequired().HasDefaultValue(0);

        // The dispatch query: Status = 0, ordered by (CampaignId, Id) for fairness within the batch.
        builder.HasIndex(e => new { e.Status, e.CampaignId, e.Id })
            .HasDatabaseName("IX_MerchantCampaignRecipients_StatusCampaignId");

        builder.HasIndex(e => new { e.CampaignId, e.CustomerId })
            .IsUnique()
            .HasDatabaseName("UX_MerchantCampaignRecipients_CampaignCustomer");

        // Progress/statistics per campaign, always read inside one tenant.
        builder.HasIndex(e => new { e.TenantId, e.CampaignId, e.Status })
            .HasDatabaseName("IX_MerchantCampaignRecipients_TenantCampaign");

        // Cancelling and progress counting both touch the pending tail of one campaign.
        builder.HasOne(e => e.Campaign)
            .WithMany()
            .HasForeignKey(e => e.CampaignId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne(e => e.Customer)
            .WithMany()
            .HasForeignKey(e => e.CustomerId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
