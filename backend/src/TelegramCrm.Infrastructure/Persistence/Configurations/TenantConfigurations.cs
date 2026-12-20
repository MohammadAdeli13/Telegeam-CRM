using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Infrastructure.Persistence.Configurations;

public sealed class TenantConfiguration : IEntityTypeConfiguration<Tenant>
{
    public void Configure(EntityTypeBuilder<Tenant> builder)
    {
        EntityMapping.MapBase(builder, "Tenants");

        builder.Property(e => e.Slug).IsRequired().HasMaxLength(40);
        builder.Property(e => e.Name).IsRequired().HasMaxLength(120);
        builder.Property(e => e.DefaultLanguage).IsRequired().HasMaxLength(8);
        builder.Property(e => e.Currency).IsRequired().HasMaxLength(3);
        builder.Property(e => e.IsActive).IsRequired();
        builder.Property(e => e.LogoStoragePath).HasMaxLength(512);
        builder.Property(e => e.DefaultProductImageStoragePath).HasMaxLength(512);
        builder.Property(e => e.RequireOrderApproval).IsRequired().HasDefaultValue(false);
        builder.Property(e => e.ShowStockCount).IsRequired().HasDefaultValue(false);
        builder.Property(e => e.LowStockThreshold).IsRequired().HasDefaultValue(5);
        builder.Property(e => e.NextOrderNumber).IsRequired().HasDefaultValue(1001);
        // v0.5.0: kept for backward compatibility with existing rows, but nothing reads or writes it any more.
        // Card-to-card orders no longer carry a payment deadline (see StorefrontService.PlaceOrderAsync and
        // OrderService.ReviewPaymentAsync); the column is retained so no destructive migration is needed.
        builder.Property(e => e.PaymentExpiryMinutes).IsRequired().HasDefaultValue(60);
        builder.Property(e => e.EnableCardToCard).IsRequired().HasDefaultValue(false);
        builder.Property(e => e.EnablePayOnDelivery).IsRequired().HasDefaultValue(true);
        builder.Property(e => e.CardNumber).HasMaxLength(32);
        builder.Property(e => e.CardHolderName).HasMaxLength(120);
        builder.Property(e => e.BankName).HasMaxLength(80);
        builder.Property(e => e.TelegramChannel).HasMaxLength(255);

        // v0.4.0-contract §2.1 — a JSON object of tenant-level feature flags. Stored as jsonb so an operator
        // can inspect it in psql; the application always reads it through TenantFeatureFlags.FromJson, which
        // degrades to «everything off» on malformed content instead of throwing.
        // v0.5.0: the column default is the all-on seed (TenantFeatureFlags.Default), not "{}" — the "{}" default
        // would read as every flag off and silently disable a shop created by a path that forgets to set it.
        builder.Property(e => e.FeatureFlags)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue(TenantFeatureFlags.DefaultJson);
        builder.Property(e => e.AllowPublicWebCatalog).IsRequired().HasDefaultValue(false);

        builder.HasIndex(e => e.Slug).IsUnique();
        builder.ToTable(t =>
        {
            t.HasCheckConstraint("CK_Tenants_Slug", "\"Slug\" ~ '^[a-z0-9-]{3,40}$'");
            t.HasCheckConstraint("CK_Tenants_PaymentExpiryMinutes", "\"PaymentExpiryMinutes\" >= 5 AND \"PaymentExpiryMinutes\" <= 10080");
            t.HasCheckConstraint("CK_Tenants_LowStockThreshold", "\"LowStockThreshold\" >= 0 AND \"LowStockThreshold\" <= 999");
        });
    }
}

public sealed class UserConfiguration : IEntityTypeConfiguration<User>
{
    public void Configure(EntityTypeBuilder<User> builder)
    {
        EntityMapping.MapBase(builder, "Users");

        builder.Property(e => e.TelegramUserId).IsRequired();
        builder.Property(e => e.Username).HasMaxLength(64);
        builder.Property(e => e.FirstName).HasMaxLength(128);
        builder.Property(e => e.LastName).HasMaxLength(128);
        builder.Property(e => e.LanguageCode).HasMaxLength(8);

        builder.HasIndex(e => e.TelegramUserId).IsUnique();
    }
}

public sealed class TenantMemberConfiguration : IEntityTypeConfiguration<TenantMember>
{
    public void Configure(EntityTypeBuilder<TenantMember> builder)
    {
        EntityMapping.MapBase(builder, "TenantMembers");
        EntityMapping.MapTenant(builder);

        builder.Property(e => e.Role).IsRequired().HasConversion<string>().HasMaxLength(32);

        // v0.8.0-contract §3.1 — the granted permission codes as a JSON array of catalogue codes. The empty array is
        // the honest default («no codes granted»), which under default-deny means no access for a MerchantStaff row.
        builder.Property(e => e.PermissionsJson)
            .IsRequired()
            .HasColumnType("jsonb")
            .HasDefaultValue("[]");

        // v0.9.0 — when the staff membership's access lapses; NULL = no expiry.
        builder.Property(e => e.AccessExpiresAtUtc);

        builder.ToTable(t =>
        {
            t.HasCheckConstraint(
                "CK_TenantMembers_PermissionsJson_IsArray",
                "jsonb_typeof(\"PermissionsJson\") = 'array'");
            // 16, not 11: the catalogue is 11 plus room for residues of retired codes (§2.2 forbids rewriting
            // existing memberships when the catalogue changes). Only length is bounded — duplicates are legal.
            t.HasCheckConstraint(
                "CK_TenantMembers_PermissionsJson_MaxItems",
                "CASE WHEN jsonb_typeof(\"PermissionsJson\") = 'array' THEN jsonb_array_length(\"PermissionsJson\") <= 16 ELSE false END");
            t.HasCheckConstraint(
                "CK_TenantMembers_OwnerNeverExpires",
                "\"Role\" <> 'MerchantOwner' OR \"AccessExpiresAtUtc\" IS NULL");
        });

        builder.HasIndex(e => new { e.TenantId, e.UserId }).IsUnique();

        builder.HasOne(e => e.Tenant)
            .WithMany(t => t.Members)
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne(e => e.User)
            .WithMany(u => u.Memberships)
            .HasForeignKey(e => e.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
