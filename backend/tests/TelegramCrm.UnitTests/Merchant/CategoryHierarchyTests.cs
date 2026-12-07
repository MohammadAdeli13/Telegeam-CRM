using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// v0.3.0-a1 §1.2/§7.1 — the category tree rules, proven against the in-memory context: three levels
/// are accepted, a fourth is refused, a self-parent and a descendant move are conflicts, a move that
/// would push an existing descendant past the cap is refused, and a delete answers
/// <c>category_has_children</c> before <c>category_in_use</c>.
/// </summary>
/// <remarks>
/// The three hierarchy codes are surfaced as HTTP <c>409</c> by
/// <c>ExceptionHandlingMiddleware.StatusFor</c>; these tests assert the domain code, which is the
/// layer that decides the outcome.
/// </remarks>
public sealed class CategoryHierarchyTests
{
    private static readonly Guid _tenantId = Guid.Parse("55555555-5555-5555-5555-555555555555");

    [Fact]
    public async Task Create_AtDepthThree_IsAccepted_AndTheDtoCarriesTheParent()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);

        var root = await service.CreateAsync(NewCategory("root", "Root"));
        var child = await service.CreateAsync(NewCategory("child", "Child", root.Id));
        var grandchild = await service.CreateAsync(NewCategory("grandchild", "Grandchild", child.Id));

        Assert.Null(root.ParentCategoryId);
        Assert.Equal(root.Id, child.ParentCategoryId);
        Assert.Equal(child.Id, grandchild.ParentCategoryId);

        // The DTO — not only the entity — carries the parent, on the way out of the service.
        var reread = await service.GetAsync(grandchild.Id);
        Assert.Equal(child.Id, reread.ParentCategoryId);
    }

    [Fact]
    public async Task Create_AtDepthFour_IsRefusedWithCategoryDepthExceeded()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var (root, child, grandchild) = await SeedChainAsync(service);
        Assert.NotNull(root);
        Assert.NotNull(child);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            NewCategory("great-grandchild", "Great grandchild", grandchild.Id)));

        Assert.Equal("category_depth_exceeded", exception.Code);
        Assert.Equal(3, await db.Categories.CountAsync());
    }

    [Fact]
    public async Task Update_WithItsOwnIdAsParent_IsRefusedWithCategoryParentInvalid()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var root = await service.CreateAsync(NewCategory("root", "Root"));

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.UpdateAsync(
            root.Id,
            new UpdateCategoryRequest(null, null, null, null, null, ParentCategoryId: root.Id)));

        Assert.Equal("category_parent_invalid", exception.Code);
        Assert.Null((await service.GetAsync(root.Id)).ParentCategoryId);
    }

    [Fact]
    public async Task Update_MovingUnderItsOwnDescendant_IsRefusedWithCategoryCycleDetected()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var (root, child, grandchild) = await SeedChainAsync(service);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.UpdateAsync(
            root.Id,
            new UpdateCategoryRequest(null, null, null, null, null, ParentCategoryId: grandchild.Id)));

        Assert.Equal("category_cycle_detected", exception.Code);
        Assert.Null((await service.GetAsync(root.Id)).ParentCategoryId);
        Assert.Equal(root.Id, (await service.GetAsync(child.Id)).ParentCategoryId);
    }

    [Fact]
    public async Task Update_MovingASubtreeThatWouldOverflowDepth_IsRefusedWithCategoryDepthExceeded()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);

        // a (1) → b (2) → c (3): b's own placement would be legal at depth 3, but c would land at 4.
        var (a, b, c) = await SeedChainAsync(service);

        // A second, unrelated branch whose child sits at depth 2.
        var d = await service.CreateAsync(NewCategory("d", "D"));
        var e = await service.CreateAsync(NewCategory("e", "E", d.Id));
        Assert.Equal(d.Id, (await service.GetAsync(e.Id)).ParentCategoryId);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.UpdateAsync(
            b.Id,
            new UpdateCategoryRequest(null, null, null, null, null, ParentCategoryId: e.Id)));

        Assert.Equal("category_depth_exceeded", exception.Code);

        // Nothing moved: the failed move must not leave a half-applied tree.
        Assert.Equal(a.Id, (await service.GetAsync(b.Id)).ParentCategoryId);
        Assert.Equal(b.Id, (await service.GetAsync(c.Id)).ParentCategoryId);
    }

    [Fact]
    public async Task Delete_CategoryWithChildren_IsRefusedWithCategoryHasChildren()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var (root, _, _) = await SeedChainAsync(service);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.DeleteAsync(root.Id));

        Assert.Equal("category_has_children", exception.Code);
        Assert.Equal(3, await db.Categories.CountAsync());
    }

    [Fact]
    public async Task Delete_CategoryWithChildrenAndProducts_ReportsHasChildrenFirst()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var (root, child, _) = await SeedChainAsync(service);
        await SeedProductAsync(db, child.Id, "Child product");

        // Both guards would fire; the contract fixes the order — children win.
        var exception = await Assert.ThrowsAsync<DomainException>(() => service.DeleteAsync(root.Id));

        Assert.Equal("category_has_children", exception.Code);
    }

    [Fact]
    public async Task Delete_CategoryWithProductsOnly_IsRefusedWithCategoryInUse()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var root = await service.CreateAsync(NewCategory("root", "Root"));
        await SeedProductAsync(db, root.Id, "Only product");

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.DeleteAsync(root.Id));

        Assert.Equal("category_in_use", exception.Code);
    }

    [Fact]
    public async Task Update_ClearParentCategory_PromotesTheCategoryToARoot()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var (root, child, _) = await SeedChainAsync(service);
        Assert.Equal(root.Id, child.ParentCategoryId);

        var updated = await service.UpdateAsync(
            child.Id,
            new UpdateCategoryRequest(null, null, null, null, null, ClearParentCategory: true));

        Assert.Null(updated.ParentCategoryId);
        Assert.Null((await service.GetAsync(child.Id)).ParentCategoryId);
    }

    [Fact]
    public void Update_WithBothParentAndClear_IsAValidationFailureOnParentCategoryId()
    {
        var validator = new UpdateCategoryRequestValidator();

        var result = validator.Validate(new UpdateCategoryRequest(
            null,
            null,
            null,
            null,
            null,
            ParentCategoryId: Guid.Parse("66666666-6666-6666-6666-666666666666"),
            ClearParentCategory: true));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "ParentCategoryId", StringComparison.Ordinal));
    }

    [Fact]
    public void Update_WithClearParentCategoryFalse_IsNotAValidationFailure()
    {
        var validator = new UpdateCategoryRequestValidator();

        var result = validator.Validate(new UpdateCategoryRequest(
            null,
            null,
            null,
            null,
            null,
            ParentCategoryId: null,
            ClearParentCategory: false));

        Assert.True(result.IsValid, Describe(result));
    }

    private static CreateCategoryRequest NewCategory(string slug, string name, Guid? parentCategoryId = null) =>
        new(name, null, slug, null, null, parentCategoryId);

    private static async Task<(CategoryDto Root, CategoryDto Child, CategoryDto Grandchild)> SeedChainAsync(
        CategoryService service)
    {
        var root = await service.CreateAsync(NewCategory("root", "Root"));
        var child = await service.CreateAsync(NewCategory("child", "Child", root.Id));
        var grandchild = await service.CreateAsync(NewCategory("grandchild", "Grandchild", child.Id));

        return (root, child, grandchild);
    }

    private static async Task SeedProductAsync(CrmDbContext db, Guid categoryId, string name)
    {
        db.Products.Add(new Product
        {
            TenantId = _tenantId,
            CategoryId = categoryId,
            Name = name,
            Price = 10m,
            Stock = 1,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });

        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
    }

    private static string Describe(FluentValidation.Results.ValidationResult result) =>
        string.Join(" | ", result.Errors.Select(failure => $"{failure.PropertyName}: {failure.ErrorMessage}"));

    private static (CrmDbContext Db, TenantContext TenantContext) CreateContext()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);

        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"category-hierarchy-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return (new CrmDbContext(options, tenantContext), tenantContext);
    }

    private static CategoryService CreateService(CrmDbContext db, TenantContext tenantContext) =>
        new(db, tenantContext, new SystemClock());
}
