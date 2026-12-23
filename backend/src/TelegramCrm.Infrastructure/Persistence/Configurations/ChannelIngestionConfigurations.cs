using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>Mappings for the channel-ingestion tables (v0.4.0-contract §4.1).</summary>
internal sealed class ChannelLinkConfiguration : IEntityTypeConfiguration<ChannelLink>
{
    public void Configure(EntityTypeBuilder<ChannelLink> builder)
    {
        EntityMapping.MapBase(builder, "ChannelLinks");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.ChatId).IsRequired();
        builder.Property(e => e.Username).HasMaxLength(64);
        builder.Property(e => e.Title).HasMaxLength(255).IsRequired();
        builder.Property(e => e.IsActive).IsRequired();
        builder.Property(e => e.LinkedByTelegramUserId);

        // One chat may be active for exactly one tenant — the DB is the final guard, the endpoint masks the race.
        // Historical (deactivated) rows are kept per tenant as the ingestion audit trail, so uniqueness only holds
        // among active links: two shops may each keep an inactive row for the same chat, but never an active one.
        builder.HasIndex(e => e.ChatId)
            .IsUnique()
            .HasFilter("\"IsActive\" = true");
        builder.HasIndex(e => new { e.TenantId, e.IsActive });
    }
}

internal sealed class IngestionSessionConfiguration : IEntityTypeConfiguration<IngestionSession>
{
    public void Configure(EntityTypeBuilder<IngestionSession> builder)
    {
        EntityMapping.MapBase(builder, "IngestionSessions");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.ChatId).IsRequired();
        builder.Property(e => e.Status).HasMaxLength(16).IsRequired();
        builder.Property(e => e.DraftCount).IsRequired();
        builder.Property(e => e.ClosedAt);

        // At most one open session per (tenant, chat); closed sessions accumulate freely.
        builder.HasIndex(e => new { e.TenantId, e.ChatId })
            .IsUnique()
            .HasFilter("\"Status\" = 'open'");
    }
}

internal sealed class ProductDraftConfiguration : IEntityTypeConfiguration<ProductDraft>
{
    public void Configure(EntityTypeBuilder<ProductDraft> builder)
    {
        EntityMapping.MapBase(builder, "ProductDrafts");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.SessionId).IsRequired();
        builder.Property(e => e.Seq).ValueGeneratedOnAdd().UseIdentityAlwaysColumn();
        builder.Property(e => e.MediaGroupId).HasMaxLength(64);
        builder.Property(e => e.SourceChatId).IsRequired();
        builder.Property(e => e.SourceMessageIds).HasColumnType("integer[]").IsRequired();
        builder.Property(e => e.FirstMessageId).IsRequired();
        builder.Property(e => e.Caption).HasColumnType("text").IsRequired();
        builder.Property(e => e.MediaJson).HasColumnType("jsonb").IsRequired();
        builder.Property(e => e.Title).HasMaxLength(200);
        builder.Property(e => e.Price).HasPrecision(18, 2);
        builder.Property(e => e.Description).HasColumnType("text");
        builder.Property(e => e.CategoryId);
        builder.Property(e => e.GlobalCategoryId);
        builder.HasOne<GlobalCategory>()
            .WithMany()
            .HasForeignKey(e => e.GlobalCategoryId)
            .HasConstraintName("FK_ProductDrafts_GlobalCategory")
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasIndex(e => e.GlobalCategoryId).HasDatabaseName("IX_ProductDrafts_GlobalCategoryId");
        builder.Property(e => e.Status).HasMaxLength(16).IsRequired();
        builder.Property(e => e.DuplicateOfProductId);
        builder.Property(e => e.DuplicateOfDraftId);
        builder.Property(e => e.ProductId);
        builder.Property(e => e.ExpiresAt).IsRequired();

        builder.HasIndex(e => new { e.TenantId, e.Status });
        builder.HasIndex(e => new { e.TenantId, e.Seq });
        builder.HasIndex(e => new { e.TenantId, e.SourceChatId, e.MediaGroupId });
        builder.HasIndex(e => new { e.Status, e.ExpiresAt });

        // Webhook replay idempotency: one draft per first message of a chat per tenant.
        builder.HasIndex(e => new { e.TenantId, e.SourceChatId, e.FirstMessageId }).IsUnique();
    }
}
