using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// §6.5 item 5 — the seeder must refuse to run when an allow-custom leaf (other-products) has a
/// retained child row (for example a stale child recreated under the v5.0.2 seed). Runs on its own
/// factory so the temporary corrupt row cannot leak into any other test class.
/// </summary>
public sealed class V0110TaxonomySeederGuardTests
{
    private const string _otherProductsSlug = "other-products";

    [PostgresFact]
    public async Task Item05_Seeder_WithChildUnderAllowCustomLeaf_ThrowsGlobalCategoryParentNotAllowedAsync()
    {
        Guid otherProductsId;
        using var factory = new CrmApiFactory();
        await TaxonomyTestSupport.EnsureSeededAsync(factory);

        var merchant = await MerchantTestClient.CreateAsync(factory, 997100031);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductAsync(merchant, categoryId);

        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        connection.Open();

        // Drop the proof row so the seeder runs its full apply path (the guard lives in the
        // post-seed assertions inside the apply transaction). The test restores the proof row by
        // running a clean seed again at the end.
        await ExecuteAsync(connection, @"DELETE FROM ""GlobalTaxonomySeeds""");

        await using (var lookup = new NpgsqlCommand(
            """SELECT "Id" FROM "GlobalCategories" WHERE "Slug" = @slug""",
            connection))
        {
            lookup.Parameters.AddWithValue("slug", _otherProductsSlug);
            var scalar = await lookup.ExecuteScalarAsync();
            Assert.True(scalar is Guid, $"other-products leaf not found, got {scalar ?? "NULL"}");
            otherProductsId = (Guid)scalar!;
        }

        Assert.Equal(0L, await CountAsync(
            connection,
            """SELECT count(*) FROM "GlobalCategories" WHERE "ParentId" = @id""",
            ("id", otherProductsId)));
        Assert.Equal(1L, await CountAsync(
            connection,
            """SELECT count(*) FROM "GlobalCategories" WHERE "Slug" = @slug""",
            ("slug", _otherProductsSlug)));

        var childId = Guid.NewGuid();
        var childSlug = $"v0110-stale-child-{childId:N}"[..36];
        try
        {
            await ExecuteAsync(
                connection,
                """
                INSERT INTO "GlobalCategories" ("Id", "Slug", "ParentId", "TitleFa", "PathFa", "Depth", "SortOrder", "AllowCustomAttributes")
                VALUES (@id, @slug, @parent, 'فرزند کهنه', 'سایر کالاها / فرزند کهنه', 2, 9999, false)
                """,
                ("id", childId),
                ("slug", childSlug),
                ("parent", otherProductsId));
            await ExecuteAsync(
                connection,
                """UPDATE "Products" SET "GlobalCategoryId" = @child WHERE "Id" = @product""",
                ("child", childId),
                ("product", productId));

            using var scope = factory.Services.CreateScope();
            var seeder = scope.ServiceProvider.GetRequiredService<IGlobalTaxonomySeeder>();
            var exception = await Assert.ThrowsAsync<DomainException>(() => seeder.SeedAsync());
            Assert.Equal("global_category_parent_not_allowed", exception.Code);
        }
        finally
        {
            await ExecuteAsync(
                connection,
                """UPDATE "Products" SET "GlobalCategoryId" = @other WHERE "Id" = @product""",
                ("other", otherProductsId),
                ("product", productId));
            await ExecuteAsync(
                connection,
                """DELETE FROM "Products" WHERE "Id" = @id""",
                ("id", productId));
            await ExecuteAsync(
                connection,
                """DELETE FROM "GlobalCategories" WHERE "Id" = @id""",
                ("id", childId));
        }

        // Once the stale child is gone the seeder is a clean no-op again.
        using (var scope = factory.Services.CreateScope())
        {
            var seeder = scope.ServiceProvider.GetRequiredService<IGlobalTaxonomySeeder>();
            await seeder.SeedAsync();
        }

        Assert.Equal(0L, await CountAsync(
            connection,
            """SELECT count(*) FROM "GlobalCategories" WHERE "ParentId" = @id""",
            ("id", otherProductsId)));
    }

    private static async Task<Guid> CreateMerchantCategoryAsync(MerchantTestClient merchant)
    {
        var slug = $"sg-{Guid.NewGuid():N}"[..16];
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/merchant/categories")
        {
            Content = JsonContent.Create(new { name = slug, slug, isActive = true }),
        };
        using var response = await merchant.Client.SendAsync(request);
        var raw = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == HttpStatusCode.Created, $"category create failed: {(int)response.StatusCode} {raw}");
        using var document = JsonDocument.Parse(raw);
        return document.RootElement.GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductAsync(MerchantTestClient merchant, Guid categoryId)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/merchant/products")
        {
            Content = JsonContent.Create(new
            {
                categoryId,
                name = "Seeder guard product",
                price = 1000m,
                stock = 5,
                isActive = true,
            }),
        };
        using var response = await merchant.Client.SendAsync(request);
        var raw = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == HttpStatusCode.Created, $"product create failed: {(int)response.StatusCode} {raw}");
        using var document = JsonDocument.Parse(raw);
        return document.RootElement.GetProperty("id").GetGuid();
    }

    private static async Task<long> CountAsync(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in arguments)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        return Convert.ToInt64(await command.ExecuteScalarAsync(), System.Globalization.CultureInfo.InvariantCulture);
    }

    private static async Task ExecuteAsync(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in arguments)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        await command.ExecuteNonQueryAsync();
    }
}
