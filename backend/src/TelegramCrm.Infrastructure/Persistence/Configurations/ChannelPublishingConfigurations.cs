using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

/// <summary>Mapping of <see cref="ChannelPost"/> (v0.4.0-contract §5.1).</summary>
public sealed class ChannelPostConfiguration : IEntityTypeConfiguration<ChannelPost>
{
    public void Configure(EntityTypeBuilder<ChannelPost> builder)
    {
        EntityMapping.MapBase(builder, "ChannelPosts");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.ProductId).IsRequired();
        builder.Property(e => e.ChatId).IsRequired();
        builder.Property(e => e.MessageIds).HasColumnType("integer[]").IsRequired();
        builder.Property(e => e.MediaGroupId).HasMaxLength(64);

        // Stored intent, never re-derived: a single photo carries no album id and one message id, so the only durable
        // description of «this body is a caption» is the one written when the post was sent.
        builder.Property(e => e.HasMedia).IsRequired();

        // The overflow follow-up is one message, so one nullable id (ADR-0020 D1); bigint because Bot API ids grow
        // past int over a channel's lifetime and the caption/send path already returns them as such.
        builder.Property(e => e.FollowUpMessageId);
        builder.Property(e => e.PublishedRevision).IsRequired();
        builder.Property(e => e.CaptionHash).HasMaxLength(64).IsFixedLength().IsRequired();
        builder.Property(e => e.Status).HasMaxLength(16).IsRequired();
        builder.Property(e => e.LastError).HasColumnType("text");

        // One product has exactly one post per chat: a second publish is an edit, never a duplicate post.
        builder.HasIndex(e => new { e.TenantId, e.ProductId, e.ChatId }).IsUnique();
        builder.HasIndex(e => new { e.TenantId, e.ProductId });
    }
}
