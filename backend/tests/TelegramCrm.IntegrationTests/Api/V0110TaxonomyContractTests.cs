using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.11.0 unified-taxonomy contract §6.5 acceptance matrix (PR-1: items 1-23, minus the PR-3-only
/// item 22 which targets the storefront category-visibility removal). Every assertion that matters is
/// cross-checked against the real PostgreSQL rows of the running API host, not only the HTTP body.
/// </summary>
public sealed class V0110TaxonomyContractTests : IClassFixture<CrmApiFactory>
{
    private const string _otherProductsSlug = "other-products";
    private const string _womenCoatsSlug = "women-coats";
    private const string _jamSpreadsSlug = "jam-spreads";

    private static readonly JsonSerializerOptions _web = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V0110TaxonomyContractTests(CrmApiFactory factory) => _factory = factory;

    private sealed record TaxFixture(
        Guid LeafId,
        Guid ParentId,
        Guid RootId,
        Guid BrandAttributeId,
        string BrandOptionCode,
        Guid ColorAttributeId,
        string ColorOptionCode,
        IReadOnlyList<Dictionary<string, object?>> RequiredRows);

    // -----------------------------------------------------------------------
    // §6.5 item 1 — default globalCategoryId on create
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item01_CreateWithoutGlobalCategoryId_DefaultsToOtherProductsAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100001);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var body = ProductBody(categoryId, "Item01 default leaf");
        var (status, created) = await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", body);

        Assert.True(status == HttpStatusCode.Created, $"expected 201 got {(int)status}: {created}");
        Assert.Equal(_otherProductsSlug, created.GetProperty("globalCategorySlug").GetString());
        Assert.Equal(otherProductsId, created.GetProperty("globalCategoryId").GetGuid());
        Assert.True(created.GetProperty("globalCategoryAllowCustomAttributes").GetBoolean());
        Assert.False(string.IsNullOrWhiteSpace(created.GetProperty("globalCategoryPathFa").GetString()));

        var productId = created.GetProperty("id").GetGuid();
        await using var conn = OpenDb();
        var storedLeaf = await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!;
        Assert.Equal(otherProductsId, storedLeaf);

        // The default catch-all is a childless depth-1 leaf with zero attributes (dataset v5.0.2).
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategories" WHERE "ParentId" = @id""",
            ("id", otherProductsId)));
        Assert.Equal(1L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategories" WHERE "Id" = @id AND "Depth" = 1 AND "ParentId" IS NULL AND "AllowCustomAttributes" IS TRUE""",
            ("id", otherProductsId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategoryAttributes" WHERE "CategoryId" = @id""",
            ("id", otherProductsId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 2 — unknown UUID is 404, non-UUID is 422, on every surface
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item02_UnknownOrMalformedGlobalCategoryId_Is404Or422OnEverySurfaceAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100003);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var productBody = ProductBody(categoryId, "Item02 anchor");
        var productId = await CreateProductExpectCreatedAsync(merchant, productBody);

        using var anon = _factory.CreateClient();
        var unknownId = Guid.NewGuid();
        var unknownText = unknownId.ToString();

        // --- 404 global_category_not_found for a random (well-formed) UUID ---
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", With(productBody, "globalCategoryId", unknownId)),
            HttpStatusCode.NotFound,
            "global_category_not_found");
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = unknownId }),
            HttpStatusCode.NotFound,
            "global_category_not_found");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/merchant/products?globalCategoryId={unknownText}"),
            HttpStatusCode.NotFound,
            "global_category_not_found");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products/discount", new Dictionary<string, object?>
            {
                ["mode"] = "percent",
                ["value"] = 10m,
                ["globalCategoryId"] = unknownId,
            }),
            HttpStatusCode.NotFound,
            "global_category_not_found");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/merchant/orders?globalCategoryId={unknownText}"),
            HttpStatusCode.NotFound,
            "global_category_not_found");
        // §4.2 error rule also covers the storefront catalogue filter (fixed in StorefrontService.ListProductsAsync:
        // an unknown global node was silently answering 200 {items:[],total:0} before this PR).
        AssertError(
            await SendAsync(anon, HttpMethod.Get, $"/api/v1/storefront/{merchant.Slug}/products?globalCategoryId={unknownText}"),
            HttpStatusCode.NotFound,
            "global_category_not_found");

        // --- 422 invalid_global_category_id for a malformed (non-UUID) value ---
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", With(productBody, "globalCategoryId", "not-a-uuid")),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = "not-a-uuid" }),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/merchant/products?globalCategoryId=not-a-uuid"),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/merchant/orders?globalCategoryId=not-a-uuid"),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await SendAsync(anon, HttpMethod.Get, $"/api/v1/storefront/{merchant.Slug}/products?globalCategoryId=not-a-uuid"),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products/discount", new Dictionary<string, object?>
            {
                ["mode"] = "percent",
                ["value"] = 10m,
                ["globalCategoryId"] = "not-a-uuid",
            }),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");

        // --- 422 invalid_global_category_id for Guid.Empty and explicit null on PATCH ---
        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", With(productBody, "globalCategoryId", Guid.Empty)),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = Guid.Empty }),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = null }),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");

        // The anchor product was never mutated by any of the failed writes.
        await using var conn = OpenDb();
        Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" = 'Item02 anchor' AND "Id" <> @id""",
            ("id", productId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 3 — non-leaf and zero-attribute leaves are not selectable
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item03a_NonLeafCategories_Are422GlobalCategoryNotSelectableAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100004);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item03a anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        // Root and mid-level nodes both have children -> not selectable.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(ProductBody(categoryId, "Item03a root"), "globalCategoryId", fixture.RootId)),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(ProductBody(categoryId, "Item03a mid"), "globalCategoryId", fixture.ParentId)),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable");
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = fixture.RootId }),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable");

        await using var conn = OpenDb();
        Assert.Equal(fixture.LeafId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" IN ('Item03a root', 'Item03a mid')"""));
    }

    [PostgresFact]
    public async Task Item03b_ZeroAttributeLeaf_Is422GlobalCategoryNotSelectableAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100005);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(merchant, ProductBody(categoryId, "Item03b anchor"));

        var syntheticLeafId = Guid.NewGuid();
        var syntheticSlug = $"v0110-zero-attr-{syntheticLeafId:N}"[..36];
        await using var conn = OpenDb();

        await ExecuteAsync(
            conn,
            """
            INSERT INTO "GlobalCategories" ("Id", "Slug", "ParentId", "TitleFa", "PathFa", "Depth", "SortOrder", "AllowCustomAttributes")
            VALUES (@id, @slug, @parent, 'برگ بدون ویژگی', 'دسته / برگ بدون ویژگی', 3, 9999, false)
            """,
            ("id", syntheticLeafId),
            ("slug", syntheticSlug),
            ("parent", fixture.ParentId));

        try
        {
            Assert.Equal(0L, await CountAsync(
                conn,
                """SELECT count(*) FROM "GlobalCategoryAttributes" WHERE "CategoryId" = @id""",
                ("id", syntheticLeafId)));

            AssertError(
                await SendAsync(
                    merchant.Client,
                    HttpMethod.Post,
                    "/api/v1/merchant/products",
                    With(ProductBody(categoryId, "Item03b zero attr create"), "globalCategoryId", syntheticLeafId)),
                HttpStatusCode.UnprocessableEntity,
                "global_category_not_selectable");
            AssertError(
                await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = syntheticLeafId }),
                HttpStatusCode.UnprocessableEntity,
                "global_category_not_selectable");

            Assert.Equal(0L, await CountAsync(
                conn,
                """SELECT count(*) FROM "Products" WHERE "GlobalCategoryId" = @id""",
                ("id", syntheticLeafId)));
        }
        finally
        {
            await ExecuteAsync(
                conn,
                """DELETE FROM "GlobalCategories" WHERE "Id" = @id""",
                ("id", syntheticLeafId));
        }
    }

    // -----------------------------------------------------------------------
    // §6.5 item 4 — other-products is selectable on create and on PATCH
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item04_OtherProducts_IsSelectableOnCreateAndPatchAsync()
    {
        var fixture = await FixtureAsync();
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100006);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var (createStatus, created) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(ProductBody(categoryId, "Item04 explicit other"), "globalCategoryId", otherProductsId));
        Assert.True(createStatus == HttpStatusCode.Created, $"expected 201 got {(int)createStatus}: {created}");
        Assert.Equal(_otherProductsSlug, created.GetProperty("globalCategorySlug").GetString());
        Assert.True(created.GetProperty("globalCategoryAllowCustomAttributes").GetBoolean());
        var explicitProductId = created.GetProperty("id").GetGuid();

        var structuredProductId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item04 structured then other", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        var (patchStatus, patched) = await PatchProductAsync(
            merchant,
            structuredProductId,
            new Dictionary<string, object?> { ["globalCategoryId"] = otherProductsId });
        Assert.True(patchStatus == HttpStatusCode.OK, $"expected 200 got {(int)patchStatus}: {patched}");
        Assert.Equal(_otherProductsSlug, patched.GetProperty("globalCategorySlug").GetString());
        Assert.True(patched.GetProperty("globalCategoryAllowCustomAttributes").GetBoolean());
        Assert.False(patched.GetProperty("hasStructuredValues").GetBoolean());

        await using var conn = OpenDb();
        Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", explicitProductId))!);
        Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", structuredProductId))!);
        // Switching leaf without resubmitting structured values drops every row that is no longer
        // valid for the new leaf (other-products has zero attributes).
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id""",
            ("id", structuredProductId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 6 — leaves endpoint returns the 225 childless leaves as an array
    // §6.5 item 7 — other-products leaf detail + 404 taxonomy_not_found
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item06_LeavesEndpoint_Returns225ChildlessLeaves_AsArray_IncludingOtherProductsAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100007);

        var (status, leaves) = await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/taxonomy/leaves");
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {leaves}");
        Assert.Equal(JsonValueKind.Array, leaves.ValueKind);

        await using var conn = OpenDb();
        var childlessCount = await CountAsync(
            conn,
            """
            SELECT count(*) FROM "GlobalCategories" c
            WHERE NOT EXISTS (SELECT 1 FROM "GlobalCategories" child WHERE child."ParentId" = c."Id")
            """);
        Assert.Equal(225L, childlessCount);
        Assert.Equal((int)childlessCount, leaves.GetArrayLength());

        var slugs = leaves.EnumerateArray().Select(item => item.GetProperty("slug").GetString() ?? string.Empty).ToList();
        Assert.Contains(_otherProductsSlug, slugs);
        Assert.Contains(_womenCoatsSlug, slugs);

        var other = leaves.EnumerateArray().Single(item => item.GetProperty("slug").GetString() == _otherProductsSlug);
        Assert.Equal(0, other.GetProperty("attributeCount").GetInt32());
        Assert.False(string.IsNullOrWhiteSpace(other.GetProperty("titleFa").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(other.GetProperty("pathFa").GetString()));

        var (searchStatus, searched) = await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/taxonomy/leaves?search=" + Uri.EscapeDataString("سایر"));
        Assert.Equal(HttpStatusCode.OK, searchStatus);
        Assert.Equal(JsonValueKind.Array, searched.ValueKind);
        Assert.Contains(searched.EnumerateArray(), item => item.GetProperty("slug").GetString() == _otherProductsSlug);
    }

    [PostgresFact]
    public async Task Item07_LeafDetail_OtherProducts_IsAllowCustomAndEmpty_UnknownIs404Async()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100008);

        var (status, detail) = await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/taxonomy/leaves/{_otherProductsSlug}");
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {detail}");
        Assert.True(detail.GetProperty("allowCustomAttributes").GetBoolean());
        Assert.Equal(0, detail.GetProperty("groups").GetArrayLength());
        Assert.Equal(_otherProductsSlug, detail.GetProperty("slug").GetString());

        var (structuredStatus, structured) = await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/taxonomy/leaves/{_womenCoatsSlug}");
        Assert.Equal(HttpStatusCode.OK, structuredStatus);
        Assert.False(structured.GetProperty("allowCustomAttributes").GetBoolean());
        Assert.True(structured.GetProperty("groups").GetArrayLength() > 0);

        AssertError(
            await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/taxonomy/leaves/does-not-exist-v0110"),
            HttpStatusCode.NotFound,
            "taxonomy_not_found");

        await using var conn = OpenDb();
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategoryAttributes" WHERE "CategoryId" = @id""",
            ("id", otherProductsId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 8 — customText is rejected on allowCustom=false, never coerced
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item08_CustomTextOnNonAllowCustomSelect_Is422NeverCoercedAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100009);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var freeTextRow = Row("color", customText: "توضیح آزاد");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item08 create free text", fixture.LeafId),
                    "structuredAttributeValues",
                    Rows(fixture, freeTextRow))),
            HttpStatusCode.UnprocessableEntity,
            "custom_value_not_allowed");

        // A customText that happens to equal a real option code is still rejected, never coerced.
        var optionLookingTextRow = Row("color", customText: fixture.ColorOptionCode);
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item08 create coerced text", fixture.LeafId),
                    "structuredAttributeValues",
                    Rows(fixture, optionLookingTextRow))),
            HttpStatusCode.UnprocessableEntity,
            "custom_value_not_allowed");

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item08 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?>
                {
                    ["structuredAttributeValues"] = Rows(fixture, freeTextRow),
                }),
            HttpStatusCode.UnprocessableEntity,
            "custom_value_not_allowed");

        await using var conn = OpenDb();
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" IN ('Item08 create free text', 'Item08 create coerced text')"""));
        Assert.Equal(fixture.RequiredRows.Count, (int)await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id""",
            ("id", productId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id AND "AttributeId" = @attr""",
            ("id", productId),
            ("attr", fixture.ColorAttributeId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 9 — customText length rules on an allow-custom select, after normalization
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item09_CustomTextOnAllowCustomSelect_LengthRulesAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100010);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item09 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        // Whitespace-only custom text -> empty after normalization.
        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?>
                {
                    ["structuredAttributeValues"] = Rows(fixture, Row("brand", customText: "   \t  ")),
                }),
            HttpStatusCode.UnprocessableEntity,
            "custom_value_empty");

        // 201 characters -> too long.
        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?>
                {
                    ["structuredAttributeValues"] = Rows(fixture, Row("brand", customText: new string('a', 201))),
                }),
            HttpStatusCode.UnprocessableEntity,
            "custom_value_too_long");

        // 200 characters -> accepted and stored verbatim as TextValue with OptionCode NULL.
        var exact = new string('a', 200);
        var (okStatus, okBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?>
            {
                ["structuredAttributeValues"] = Rows(fixture, Row("brand", customText: exact)),
            });
        Assert.True(okStatus == HttpStatusCode.OK, $"expected 200 got {(int)okStatus}: {okBody}");

        await using var conn = OpenDb();
        Assert.Equal(exact, await ScalarAsync<string>(
            conn,
            """
            SELECT "TextValue" FROM "ProductAttributeValues"
            WHERE "ProductId" = @id AND "AttributeId" = @attr
            """,
            ("id", productId),
            ("attr", fixture.BrandAttributeId))!);
        Assert.Equal(0L, await CountAsync(
            conn,
            """
            SELECT count(*) FROM "ProductAttributeValues"
            WHERE "ProductId" = @id AND "AttributeId" = @attr AND "OptionCode" IS NOT NULL
            """,
            ("id", productId),
            ("attr", fixture.BrandAttributeId)));
        Assert.Equal(1L, await CountAsync(
            conn,
            """
            SELECT count(*) FROM "ProductAttributeValues"
            WHERE "ProductId" = @id AND "AttributeId" = @attr AND "DataType" = 'select' AND char_length("TextValue") = 200
            """,
            ("id", productId),
            ("attr", fixture.BrandAttributeId)));

        var product = await GetProductAsync(merchant, productId);
        var brandValue = FindStructuredValue(product, "brand");
        Assert.Equal(exact, brandValue.GetProperty("customText").GetString());
        Assert.False(brandValue.TryGetProperty("optionCode", out _));

        // The cap is applied to the normalized text: 200 characters padded with spaces raw (204 chars)
        // normalizes to exactly 200 and must be accepted.
        var padded = "  " + new string('b', 200) + "  ";
        var (paddedStatus, paddedBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?>
            {
                ["structuredAttributeValues"] = Rows(fixture, Row("brand", customText: padded)),
            });
        Assert.True(paddedStatus == HttpStatusCode.OK, $"expected 200 got {(int)paddedStatus}: {paddedBody}");
        Assert.Equal(200L, await CountAsync(
            conn,
            """
            SELECT char_length("TextValue") FROM "ProductAttributeValues"
            WHERE "ProductId" = @id AND "AttributeId" = @attr
            """,
            ("id", productId),
            ("attr", fixture.BrandAttributeId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 10 — Persian normalization (Arabic yeh/kaf -> Persian, trimmed)
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item10_CustomText_PersianNormalization_StoresFoldedValueAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100011);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item10 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        // Arabic yeh (U+064A) and kaf (U+0643) with surrounding spaces.
        var arabicInput = "  \u0639\u0644\u064A\u0643  ";
        var expected = "\u0639\u0644\u06CC\u06A9";

        var (status, body) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?>
            {
                ["structuredAttributeValues"] = Rows(fixture, Row("brand", customText: arabicInput)),
            });
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {body}");

        var product = await GetProductAsync(merchant, productId);
        Assert.Equal(expected, FindStructuredValue(product, "brand").GetProperty("customText").GetString());

        await using var conn = OpenDb();
        Assert.Equal(expected, await ScalarAsync<string>(
            conn,
            """
            SELECT "TextValue" FROM "ProductAttributeValues"
            WHERE "ProductId" = @id AND "AttributeId" = @attr
            """,
            ("id", productId),
            ("attr", fixture.BrandAttributeId))!);
    }

    // -----------------------------------------------------------------------
    // §6.5 item 11 — optionCode + customText ambiguous; neither missing
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item11_StructuredValueAmbiguousAndMissing_Are422Async()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100012);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var ambiguousRow = Row("brand", optionCode: fixture.BrandOptionCode, customText: "برند دلخواه");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item11 ambiguous create", fixture.LeafId),
                    "structuredAttributeValues",
                    Rows(fixture, ambiguousRow))),
            HttpStatusCode.UnprocessableEntity,
            "structured_value_ambiguous");

        var missingRow = new Dictionary<string, object?> { ["attributeCode"] = "brand" };
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item11 missing create", fixture.LeafId),
                    "structuredAttributeValues",
                    Rows(fixture, missingRow))),
            HttpStatusCode.UnprocessableEntity,
            "structured_value_missing");

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item11 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?>
                {
                    ["structuredAttributeValues"] = Rows(fixture, ambiguousRow),
                }),
            HttpStatusCode.UnprocessableEntity,
            "structured_value_ambiguous");
        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?>
                {
                    ["structuredAttributeValues"] = Rows(fixture, missingRow),
                }),
            HttpStatusCode.UnprocessableEntity,
            "structured_value_missing");

        await using var conn = OpenDb();
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" IN ('Item11 ambiguous create', 'Item11 missing create')"""));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id AND "AttributeId" = @attr""",
            ("id", productId),
            ("attr", fixture.BrandAttributeId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 12 — DB CHECK guards on ProductAttributeValues hold under direct SQL
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item12_DirectSql_ProductAttributeValueCheckConstraints_RejectAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100013);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item12 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        await using var conn = OpenDb();
        const string insertSql = """
            INSERT INTO "ProductAttributeValues"
                ("Id", "TenantId", "ProductId", "AttributeId", "DataType", "TextValue", "NumberValue", "BooleanValue", "OptionCode")
            VALUES
                (@id, @tenant, @product, @attribute, 'select', @text, NULL, NULL, @option)
            """;

        // 1. select row carrying both OptionCode and TextValue violates the shape check.
        var both = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(
            conn,
            insertSql,
            ("id", Guid.NewGuid()),
            ("tenant", merchant.TenantId),
            ("product", productId),
            ("attribute", fixture.BrandAttributeId),
            ("text", "both-populated"),
            ("option", fixture.BrandOptionCode)));
        Assert.Equal(PostgresErrorCodes.CheckViolation, both.SqlState);
        Assert.Equal("CK_ProductAttributeValues_Shape_Select", both.ConstraintName);

        // 2. select row with neither OptionCode nor TextValue violates the same shape check.
        var neither = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(
            conn,
            insertSql,
            ("id", Guid.NewGuid()),
            ("tenant", merchant.TenantId),
            ("product", productId),
            ("attribute", fixture.BrandAttributeId),
            ("text", DBNull.Value),
            ("option", DBNull.Value)));
        Assert.Equal(PostgresErrorCodes.CheckViolation, neither.SqlState);
        Assert.Equal("CK_ProductAttributeValues_Shape_Select", neither.ConstraintName);

        // 3. a 201-character custom value violates the DB length guard.
        var tooLong = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(
            conn,
            insertSql,
            ("id", Guid.NewGuid()),
            ("tenant", merchant.TenantId),
            ("product", productId),
            ("attribute", fixture.BrandAttributeId),
            ("text", new string('x', 201)),
            ("option", DBNull.Value)));
        Assert.Equal(PostgresErrorCodes.CheckViolation, tooLong.SqlState);
        Assert.Equal("CK_ProductAttributeValues_SelectTextLength", tooLong.ConstraintName);

        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id AND "AttributeId" = @attr""",
            ("id", productId),
            ("attr", fixture.BrandAttributeId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 13 — custom specifications are refused on non-allow-custom leaves
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item13_CustomSpecifications_OnNonAllowCustomLeaf_Are422Async()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100014);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var twoRows = new List<Dictionary<string, object?>>
        {
            new() { ["title"] = "جنس", ["value"] = "نخ" },
        };

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    With(
                        ProductBody(categoryId, "Item13 create specs", fixture.LeafId),
                        "structuredAttributeValues",
                        Rows(fixture)),
                    "customSpecifications",
                    twoRows)),
            HttpStatusCode.UnprocessableEntity,
            "custom_specs_not_allowed");

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item13 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?> { ["customSpecifications"] = twoRows }),
            HttpStatusCode.UnprocessableEntity,
            "custom_specs_not_allowed");

        await using var conn = OpenDb();
        Assert.Equal(1L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategories" WHERE "AllowCustomAttributes" IS TRUE"""));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" = 'Item13 create specs'"""));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 14 — custom specification row cap and dense 0-based positions
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item14_CustomSpecifications_TwentyRowCap_DensePositionsAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100015);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item14 too many create"),
                    "customSpecifications",
                    Specs(21))),
            HttpStatusCode.UnprocessableEntity,
            "custom_specs_too_many");

        var productId = await CreateProductExpectCreatedAsync(merchant, ProductBody(categoryId, "Item14 anchor"));

        AssertError(
            await PatchProductAsync(
                merchant,
                productId,
                new Dictionary<string, object?> { ["customSpecifications"] = Specs(21) }),
            HttpStatusCode.UnprocessableEntity,
            "custom_specs_too_many");

        await using var conn = OpenDb();
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" = 'Item14 too many create'"""));

        var twenty = Specs(20);
        var (status, body) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["customSpecifications"] = twenty });
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {body}");

        var product = await GetProductAsync(merchant, productId);
        var rows = product.GetProperty("customSpecifications").EnumerateArray().ToList();
        Assert.Equal(20, rows.Count);
        for (var index = 0; index < rows.Count; index++)
        {
            Assert.Equal(index, rows[index].GetProperty("position").GetInt32());
            Assert.Equal($"ویژگی {index + 1}", rows[index].GetProperty("title").GetString());
            Assert.Equal($"مقدار {index + 1}", rows[index].GetProperty("value").GetString());
        }

        Assert.Equal(20L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));
        Assert.Equal(20L, await CountAsync(
            conn,
            """SELECT count(DISTINCT "Position") FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id AND "Position" NOT BETWEEN 0 AND 19""",
            ("id", productId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 15 — custom specification title rules
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item15_CustomSpecifications_TitleRules_Are422Async()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100016);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item15 blank title"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = "   ", ["value"] = "مقدار" },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "custom_spec_title_invalid");

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item15 long title"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = new string('t', 81), ["value"] = "مقدار" },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "custom_spec_title_invalid");

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item15 duplicate title"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = "Material", ["value"] = "Cotton" },
                        new() { ["title"] = "material", ["value"] = "Wool" },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "duplicate_custom_spec_title");

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item15 duplicate padded title"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = "Material", ["value"] = "Cotton" },
                        new() { ["title"] = "  Material  ", ["value"] = "Wool" },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "duplicate_custom_spec_title");

        await using var conn = OpenDb();
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" LIKE 'Item15 %'"""));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 16 — custom specification value rules
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item16_CustomSpecifications_ValueRules_AndMaxBoundsAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100017);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item16 blank value"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = "جنس", ["value"] = "   " },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "custom_spec_value_invalid");

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                With(
                    ProductBody(categoryId, "Item16 long value"),
                    "customSpecifications",
                    new List<Dictionary<string, object?>>
                    {
                        new() { ["title"] = "جنس", ["value"] = new string('v', 501) },
                    })),
            HttpStatusCode.UnprocessableEntity,
            "custom_spec_value_invalid");

        var title80 = new string('t', 80);
        var value500 = new string('v', 500);
        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(
                ProductBody(categoryId, "Item16 max bounds"),
                "customSpecifications",
                new List<Dictionary<string, object?>>
                {
                    new() { ["title"] = title80, ["value"] = value500 },
                }));
        Assert.True(status == HttpStatusCode.Created, $"expected 201 got {(int)status}: {body}");

        var productId = body.GetProperty("id").GetGuid();
        var product = await GetProductAsync(merchant, productId);
        var rows = product.GetProperty("customSpecifications").EnumerateArray().ToList();
        Assert.Single(rows);
        Assert.Equal(title80, rows[0].GetProperty("title").GetString());
        Assert.Equal(value500, rows[0].GetProperty("value").GetString());

        await using var conn = OpenDb();
        Assert.Equal(1L, await CountAsync(
            conn,
            """
            SELECT count(*) FROM "ProductCustomSpecifications"
            WHERE "ProductId" = @id AND char_length("Title") = 80 AND char_length("Value") = 500
            """,
            ("id", productId)));
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Name" IN ('Item16 blank value', 'Item16 long value')"""));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 17 — [] clears, omitted leaves untouched
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item17_CustomSpecifications_EmptyArrayClears_OmittedKeepsAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100018);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var (createStatus, created) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(
                ProductBody(categoryId, "Item17 anchor"),
                "customSpecifications",
                new List<Dictionary<string, object?>>
                {
                    new() { ["title"] = "جنس", ["value"] = "نخ" },
                    new() { ["title"] = "رنگ‌بندی", ["value"] = "تک‌رنگ" },
                }));
        Assert.True(createStatus == HttpStatusCode.Created, $"expected 201 got {(int)createStatus}: {created}");
        var productId = created.GetProperty("id").GetGuid();

        await using var conn = OpenDb();
        Assert.Equal(2L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));

        // PATCH that omits customSpecifications leaves the rows untouched.
        var (patchStatus, patchBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["name"] = "Item17 renamed" });
        Assert.True(patchStatus == HttpStatusCode.OK, $"expected 200 got {(int)patchStatus}: {patchBody}");
        Assert.Equal(2L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));

        var afterOmitted = await GetProductAsync(merchant, productId);
        var kept = afterOmitted.GetProperty("customSpecifications").EnumerateArray().ToList();
        Assert.Equal(2, kept.Count);
        Assert.Equal("جنس", kept[0].GetProperty("title").GetString());
        Assert.Equal("رنگ‌بندی", kept[1].GetProperty("title").GetString());
        Assert.Equal(0, kept[0].GetProperty("position").GetInt32());
        Assert.Equal(1, kept[1].GetProperty("position").GetInt32());

        // An explicit empty array clears every row (read-back [], no rows in the table).
        var (clearStatus, clearBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["customSpecifications"] = Array.Empty<Dictionary<string, object?>>() });
        Assert.True(clearStatus == HttpStatusCode.OK, $"expected 200 got {(int)clearStatus}: {clearBody}");
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));

        var afterClear = await GetProductAsync(merchant, productId);
        Assert.True(afterClear.TryGetProperty("customSpecifications", out var cleared), $"missing customSpecifications: {afterClear}");
        Assert.Equal(JsonValueKind.Array, cleared.ValueKind);
        Assert.Equal(0, cleared.GetArrayLength());

        // A later omitted PATCH still sees an empty sheet, never resurrecting the cleared rows.
        var (againStatus, againBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["name"] = "Item17 renamed twice" });
        Assert.True(againStatus == HttpStatusCode.OK, $"expected 200 got {(int)againStatus}: {againBody}");
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 18 — FK RESTRICT: an in-use global category cannot be deleted
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item18_DirectSql_DeleteInUseGlobalCategory_FailsWithFkRestrictAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100019);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item18 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        await using var conn = OpenDb();

        // The FK must be RESTRICT (no cascade, no set-null) — confdeltype 'r'.
        var deleteAction = await ScalarAsync<string>(
            conn,
            """SELECT confdeltype::text FROM pg_constraint WHERE conname = 'FK_Products_GlobalCategory'""")!;
        Assert.Equal("r", deleteAction);

        var violation = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(
            conn,
            """DELETE FROM "GlobalCategories" WHERE "Id" = @id""",
            ("id", fixture.LeafId)));
        Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, violation.SqlState);
        Assert.Equal("FK_Products_GlobalCategory", violation.ConstraintName);

        Assert.Equal(1L, await CountAsync(
            conn,
            """SELECT count(*) FROM "GlobalCategories" WHERE "Id" = @id""",
            ("id", fixture.LeafId)));
        Assert.Equal(fixture.LeafId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);
    }

    // -----------------------------------------------------------------------
    // §6.5 item 19 — bulk discount target rules and subtree price update
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item19_BulkDiscount_TargetRules_AndSubtreePriceUpdateAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100020);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var insideProductId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item19 inside subtree", fixture.LeafId, price: 1000m),
                "structuredAttributeValues",
                Rows(fixture)));
        var outsideProductId = await CreateProductExpectCreatedAsync(
            merchant,
            ProductBody(categoryId, "Item19 outside subtree", price: 2000m));

        // Both category keys at once -> 422 discount_target_conflict.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products/discount",
                new Dictionary<string, object?>
                {
                    ["mode"] = "percent",
                    ["value"] = 10m,
                    ["globalCategoryId"] = fixture.RootId,
                    ["categoryId"] = categoryId,
                }),
            HttpStatusCode.UnprocessableEntity,
            "discount_target_conflict");

        // Neither target -> 400 discount_target_required.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products/discount",
                new Dictionary<string, object?> { ["mode"] = "percent", ["value"] = 10m }),
            HttpStatusCode.BadRequest,
            "discount_target_required");

        // More than one target (globalCategoryId + productIds) -> 400 discount_target_required.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products/discount",
                new Dictionary<string, object?>
                {
                    ["mode"] = "percent",
                    ["value"] = 10m,
                    ["globalCategoryId"] = fixture.RootId,
                    ["productIds"] = new[] { insideProductId },
                }),
            HttpStatusCode.BadRequest,
            "discount_target_required");

        // Empty productIds list -> 400 discount_target_required.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products/discount",
                new Dictionary<string, object?>
                {
                    ["mode"] = "percent",
                    ["value"] = 10m,
                    ["productIds"] = Array.Empty<Guid>(),
                }),
            HttpStatusCode.BadRequest,
            "discount_target_required");

        // Subtree discount on the root rewrites only the descendant product's price.
        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products/discount",
            new Dictionary<string, object?>
            {
                ["mode"] = "percent",
                ["value"] = 10m,
                ["globalCategoryId"] = fixture.RootId,
            });
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {body}");
        Assert.Equal(1, body.GetProperty("updatedCount").GetInt32());
        Assert.Equal(fixture.RootId, body.GetProperty("globalCategoryId").GetGuid());

        var inside = await GetProductAsync(merchant, insideProductId);
        var outside = await GetProductAsync(merchant, outsideProductId);
        Assert.Equal(900m, inside.GetProperty("price").GetDecimal());
        Assert.Equal(2000m, outside.GetProperty("price").GetDecimal());

        await using var conn = OpenDb();
        Assert.Equal(900m, await ScalarAsync<decimal>(
            conn,
            """SELECT "Price" FROM "Products" WHERE "Id" = @id""",
            ("id", insideProductId)));
        Assert.Equal(2000m, await ScalarAsync<decimal>(
            conn,
            """SELECT "Price" FROM "Products" WHERE "Id" = @id""",
            ("id", outsideProductId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 20 — order list and storefront list filters are subtree filters
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item20_OrderListAndStorefrontFilters_UseSubtreeAsync()
    {
        var fixture = await FixtureAsync();
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100021);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var insideProductId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item20 inside subtree", fixture.LeafId, price: 1000m),
                "structuredAttributeValues",
                Rows(fixture)));
        var outsideProductId = await CreateProductExpectCreatedAsync(
            merchant,
            ProductBody(categoryId, "Item20 outside subtree", price: 1200m));

        await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            9001,
            OrderStatus.Pending,
            lines: [new SeedLine(insideProductId, "Item20 inside subtree", 1, 1000m)]);
        await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            9002,
            OrderStatus.Pending,
            lines: [new SeedLine(outsideProductId, "Item20 outside subtree", 1, 1200m)]);

        // Root filter matches descendants (leaf product) only.
        var (rootStatus, rootOrders) = await SendAsync(
            merchant.Client,
            HttpMethod.Get,
            $"/api/v1/merchant/orders?globalCategoryId={fixture.RootId}");
        Assert.Equal(HttpStatusCode.OK, rootStatus);
        Assert.Equal(1, V040TestSupport.Count(rootOrders));
        Assert.Equal(9001, Assert.Single(V040TestSupport.OrderNumbers(rootOrders)));

        // Leaf filter matches the same order; far-away other-products root matches only 9002.
        var (leafStatus, leafOrders) = await SendAsync(
            merchant.Client,
            HttpMethod.Get,
            $"/api/v1/merchant/orders?globalCategoryId={fixture.LeafId}");
        Assert.Equal(HttpStatusCode.OK, leafStatus);
        Assert.Equal(1, V040TestSupport.Count(leafOrders));
        Assert.Equal(9001, Assert.Single(V040TestSupport.OrderNumbers(leafOrders)));

        var (otherStatus, otherOrders) = await SendAsync(
            merchant.Client,
            HttpMethod.Get,
            $"/api/v1/merchant/orders?globalCategoryId={otherProductsId}");
        Assert.Equal(HttpStatusCode.OK, otherStatus);
        Assert.Equal(1, V040TestSupport.Count(otherOrders));
        Assert.Equal(9002, Assert.Single(V040TestSupport.OrderNumbers(otherOrders)));

        using var anon = _factory.CreateClient();

        var (allStatus, allProducts) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products");
        Assert.Equal(HttpStatusCode.OK, allStatus);
        Assert.Equal(2, allProducts.GetProperty("total").GetInt32());

        var (storeRootStatus, storeRoot) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products?globalCategoryId={fixture.RootId}");
        Assert.Equal(HttpStatusCode.OK, storeRootStatus);
        Assert.Equal(1, storeRoot.GetProperty("total").GetInt32());
        Assert.Equal(insideProductId, Assert.Single(ProductIds(storeRoot)));

        var (storeOtherStatus, storeOther) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products?globalCategoryId={otherProductsId}");
        Assert.Equal(HttpStatusCode.OK, storeOtherStatus);
        Assert.Equal(1, storeOther.GetProperty("total").GetInt32());
        Assert.Equal(outsideProductId, Assert.Single(ProductIds(storeOther)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 21 — PATCH: omitted globalCategoryId unchanged, supplied re-validated
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item21_PatchGlobalCategoryId_OmittedUnchanged_SuppliedRevalidatedAsync()
    {
        var fixture = await FixtureAsync();
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100022);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Item21 anchor", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        await using var conn = OpenDb();

        // Omitted -> link stays untouched and structured values survive.
        var (renameStatus, renameBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["name"] = "Item21 renamed" });
        Assert.True(renameStatus == HttpStatusCode.OK, $"expected 200 got {(int)renameStatus}: {renameBody}");
        Assert.Equal(fixture.LeafId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);
        Assert.Equal(fixture.RequiredRows.Count, (int)await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id""",
            ("id", productId)));

        // Supplied non-leaf -> re-validated, link unchanged.
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = fixture.RootId }),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable");
        Assert.Equal(fixture.LeafId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);

        // Explicit null -> 422 invalid_global_category_id, never a silent clear.
        AssertError(
            await PatchProductAsync(merchant, productId, new Dictionary<string, object?> { ["globalCategoryId"] = null }),
            HttpStatusCode.UnprocessableEntity,
            "invalid_global_category_id");
        Assert.Equal(fixture.LeafId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);

        // Supplied selectable leaf -> link moves to other-products, stale rows dropped, legacy category kept.
        var (moveStatus, moveBody) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?> { ["globalCategoryId"] = otherProductsId });
        Assert.True(moveStatus == HttpStatusCode.OK, $"expected 200 got {(int)moveStatus}: {moveBody}");
        Assert.Equal(_otherProductsSlug, moveBody.GetProperty("globalCategorySlug").GetString());
        Assert.Equal(categoryId, moveBody.GetProperty("categoryId").GetGuid());
        Assert.False(moveBody.GetProperty("hasStructuredValues").GetBoolean());
        Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", productId))!);
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductAttributeValues" WHERE "ProductId" = @id""",
            ("id", productId)));
    }

    // -----------------------------------------------------------------------
    // §6.5 item 23 — tenant scoping and delete cascade of custom specifications
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Item23_CustomSpecifications_TenantScoped_AndCascadeOnProductDeleteAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchantA = await MerchantTestClient.CreateAsync(_factory, 997100023);
        var categoryA = await CreateMerchantCategoryAsync(merchantA);
        var merchantB = await MerchantTestClient.CreateAsync(_factory, 997100024);
        var categoryB = await CreateMerchantCategoryAsync(merchantB);

        var (statusA, bodyA) = await SendAsync(
            merchantA.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(
                ProductBody(categoryA, "Item23 tenant A"),
                "customSpecifications",
                new List<Dictionary<string, object?>>
                {
                    new() { ["title"] = "الف", ["value"] = "یک" },
                    new() { ["title"] = "ب", ["value"] = "دو" },
                }));
        Assert.True(statusA == HttpStatusCode.Created, $"expected 201 got {(int)statusA}: {bodyA}");
        var productA = bodyA.GetProperty("id").GetGuid();

        var (statusB, bodyB) = await SendAsync(
            merchantB.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(
                ProductBody(categoryB, "Item23 tenant B"),
                "customSpecifications",
                new List<Dictionary<string, object?>>
                {
                    new() { ["title"] = "ج", ["value"] = "سه" },
                }));
        Assert.True(statusB == HttpStatusCode.Created, $"expected 201 got {(int)statusB}: {bodyB}");
        var productB = bodyB.GetProperty("id").GetGuid();

        await using var conn = OpenDb();
        Assert.Equal(2L, await CountAsync(
            conn,
            """
            SELECT count(*) FROM "ProductCustomSpecifications"
            WHERE "ProductId" = @id AND "TenantId" = @tenant
            """,
            ("id", productA),
            ("tenant", merchantA.TenantId)));
        Assert.Equal(1L, await CountAsync(
            conn,
            """
            SELECT count(*) FROM "ProductCustomSpecifications"
            WHERE "ProductId" = @id AND "TenantId" = @tenant
            """,
            ("id", productB),
            ("tenant", merchantB.TenantId)));

        // Global query filter: tenant A cannot see tenant B's rows; IgnoreQueryFilters can.
        using (var scope = _factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchantA.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            Assert.Equal(2, await db.ProductCustomSpecifications.CountAsync(row => row.ProductId == productA));
            Assert.Equal(0, await db.ProductCustomSpecifications.CountAsync(row => row.ProductId == productB));
            Assert.Equal(1, await db.ProductCustomSpecifications.IgnoreQueryFilters().CountAsync(row => row.ProductId == productB));
        }

        // Deleting tenant A's product cascades only its own specification rows.
        var deleteResponse = await merchantA.Client.DeleteAsync($"/api/v1/merchant/products/{productA}");
        Assert.Equal(HttpStatusCode.NoContent, deleteResponse.StatusCode);

        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productA)));
        Assert.Equal(1L, await CountAsync(
            conn,
            """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
            ("id", productB)));
    }

    // -----------------------------------------------------------------------
    // §4.2 / D2 — additive storefront chip groups route
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task D2_StorefrontCategoryGroups_ChipsOnlyLeavesWithActiveProductsAsync()
    {
        var fixture = await FixtureAsync();
        var otherProductsId = await OtherProductsIdAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100025);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var leafProductId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "D2 leaf product", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));
        var otherProductId = await CreateProductExpectCreatedAsync(
            merchant,
            ProductBody(categoryId, "D2 other product"));
        var inactiveProductId = await CreateProductExpectCreatedAsync(
            merchant,
            ProductBody(categoryId, "D2 inactive product", isActive: false));

        Guid JamSpreadsId()
        {
            using var scope = _factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            return db.GlobalCategories.AsNoTracking().Single(c => c.Slug == _jamSpreadsSlug).Id;
        }

        // File the inactive product under a different childless leaf (plain select band).
        var jamSpreadsId = JamSpreadsId();
        Assert.NotEqual(fixture.LeafId, jamSpreadsId);
        var (moveStatus, moveBody) = await PatchProductAsync(
            merchant,
            inactiveProductId,
            new Dictionary<string, object?> { ["globalCategoryId"] = jamSpreadsId });
        Assert.True(moveStatus == HttpStatusCode.OK, $"expected 200 got {(int)moveStatus}: {moveBody}");

        using var anon = _factory.CreateClient();
        var (status, body) = await SendAsync(anon, HttpMethod.Get, $"/api/v1/storefront/{merchant.Slug}/category-groups");
        Assert.True(status == HttpStatusCode.OK, $"expected 200 got {(int)status}: {body}");

        var groups = body.GetProperty("groups").EnumerateArray().ToList();
        Assert.Equal(2, groups.Count);

        var chips = groups.SelectMany(group => group.GetProperty("categories").EnumerateArray()).ToList();
        Assert.Equal(2, chips.Count);
        Assert.Equal(
            new[] { _otherProductsSlug, _womenCoatsSlug },
            chips.Select(chip => chip.GetProperty("slug").GetString() ?? string.Empty).OrderBy(slug => slug, StringComparer.Ordinal).ToList());

        foreach (var chip in chips)
        {
            Assert.Equal(1, chip.GetProperty("activeProductCount").GetInt32());
            Assert.False(string.IsNullOrWhiteSpace(chip.GetProperty("nameFa").GetString()));
            Assert.False(string.IsNullOrWhiteSpace(chip.GetProperty("rootTitleFa").GetString()));
        }

        var leafChip = chips.Single(chip => chip.GetProperty("slug").GetString() == _womenCoatsSlug);
        Assert.Equal(fixture.LeafId, leafChip.GetProperty("id").GetGuid());
        Assert.Equal(fixture.RootId, leafChip.GetProperty("rootId").GetGuid());

        var otherChip = chips.Single(chip => chip.GetProperty("slug").GetString() == _otherProductsSlug);
        Assert.Equal(otherProductsId, otherChip.GetProperty("id").GetGuid());
        Assert.Equal(otherProductsId, otherChip.GetProperty("rootId").GetGuid());

        Assert.Equal(
            new[] { fixture.RootId, otherProductsId },
            groups.Select(group => group.GetProperty("rootId").GetGuid()).OrderBy(id => id).ToList());

        // No chip for the inactive product's leaf.
        Assert.NotEqual(jamSpreadsId, leafChip.GetProperty("id").GetGuid());
        Assert.DoesNotContain(
            chips,
            chip => chip.GetProperty("slug").GetString() == _jamSpreadsSlug);
        Assert.NotEqual(Guid.Empty, leafProductId);
        Assert.NotEqual(Guid.Empty, otherProductId);

        // Additive D2 contract: the legacy flat /categories array keeps answering 200.
        var (legacyStatus, legacyBody) = await SendAsync(anon, HttpMethod.Get, $"/api/v1/storefront/{merchant.Slug}/categories");
        Assert.Equal(HttpStatusCode.OK, legacyStatus);
        Assert.Equal(JsonValueKind.Array, legacyBody.ValueKind);
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // §5.5 item 8 — channel caption / share remap (§4.6): rows come from the global taxonomy
    // tables and ProductCustomSpecifications only; SpecificationsJson is never read.
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Caption_OtherProductsProduct_ShowsCustomRowsOnly_WithoutLegacyJsonBracesAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100031);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var otherProductsId = await OtherProductsIdAsync();

        var customRows = new List<Dictionary<string, object?>>
        {
            new() { ["title"] = "جنس", ["value"] = "نخ پنبه" },
            new() { ["title"] = "دوخت", ["value"] = "دست‌دوز" },
        };

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Caption other-products", otherProductsId),
                "customSpecifications",
                customRows));

        await using (var conn = OpenDb())
        {
            await ExecuteAsync(
                conn,
                """UPDATE "Products" SET "SpecificationsJson" = '[{"key":"LegacyKey","value":"LegacyValue"}]' WHERE "Id" = @id""",
                ("id", productId));
        }

        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            $"/api/v1/merchant/products/{productId}/channel-post");

        Assert.Equal(HttpStatusCode.OK, status);
        var captionText = body.GetProperty("captionText").GetString()!;
        var captionHtml = body.GetProperty("captionHtml").GetString()!;

        Assert.Contains("جنس: نخ پنبه", captionText, StringComparison.Ordinal);
        Assert.Contains("دوخت: دست‌دوز", captionText, StringComparison.Ordinal);
        Assert.True(
            captionText.IndexOf("جنس:", StringComparison.Ordinal) < captionText.IndexOf("دوخت:", StringComparison.Ordinal),
            $"custom rows must keep their Position order: {captionText}");
        Assert.DoesNotContain("LegacyKey", captionText, StringComparison.Ordinal);
        Assert.DoesNotContain("LegacyKey", captionHtml, StringComparison.Ordinal);
        Assert.DoesNotContain('{', captionText);
        Assert.DoesNotContain('{', captionHtml);
        Assert.DoesNotContain('}', captionText);
    }

    [PostgresFact]
    public async Task Caption_StructuredProduct_ShowsGroupedOrderedRows_FromTaxonomyAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100032);
        var categoryId = await CreateMerchantCategoryAsync(merchant);

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Caption structured", fixture.LeafId),
                "structuredAttributeValues",
                Rows(fixture)));

        await using (var conn = OpenDb())
        {
            await ExecuteAsync(
                conn,
                """UPDATE "Products" SET "SpecificationsJson" = '[{"key":"LegacyKey","value":"LegacyValue"}]' WHERE "Id" = @id""",
                ("id", productId));
        }

        List<GlobalCategoryAttribute> attributes;
        List<GlobalAttributeOption> options;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            attributes = await db.GlobalCategoryAttributes.AsNoTracking()
                .Where(attribute => attribute.CategoryId == fixture.LeafId && attribute.IsRequired)
                .OrderBy(attribute => attribute.SortOrder)
                .ThenBy(attribute => attribute.Code)
                .ToListAsync();
            options = await db.GlobalAttributeOptions.AsNoTracking()
                .Where(option => attributes.Select(attribute => attribute.Id).Contains(option.AttributeId))
                .ToListAsync();
        }

        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            $"/api/v1/merchant/products/{productId}/channel-post");
        Assert.Equal(HttpStatusCode.OK, status);

        var captionText = body.GetProperty("captionText").GetString()!;
        var captionHtml = body.GetProperty("captionHtml").GetString()!;

        Assert.DoesNotContain("LegacyKey", captionText, StringComparison.Ordinal);
        Assert.DoesNotContain("LegacyKey", captionHtml, StringComparison.Ordinal);

        var previousIndex = -1;
        foreach (var attribute in attributes)
        {
            var matches = fixture.RequiredRows
                .Where(candidate => (string)candidate["attributeCode"]! == attribute.Code)
                .ToList();
            Assert.True(matches.Count == 1, $"expected one required row for '{attribute.Code}' ({attribute.DataType}), got {matches.Count}; required codes: {string.Join(',', fixture.RequiredRows.Select(row => row["attributeCode"]))}");
            var row = matches[0];
            var marker = $"{attribute.TitleFa}: ";
            var markerIndex = captionText.IndexOf(marker, StringComparison.Ordinal);
            Assert.True(markerIndex >= 0, $"missing label '{marker}' in caption: {captionText}");
            Assert.True(markerIndex > previousIndex, $"attribute '{attribute.Code}' rendered out of (SortOrder, Code) order: {captionText}");
            previousIndex = markerIndex;

            if (attribute.DataType == "select")
            {
                var optionCode = (string)row["optionCode"]!;
                var optionLabel = options.Single(option => option.AttributeId == attribute.Id && option.Code == optionCode).LabelFa;
                Assert.Contains($"{marker}{optionLabel}", captionText, StringComparison.Ordinal);
            }

            if (!string.IsNullOrWhiteSpace(attribute.GroupFa))
            {
                Assert.Contains($"<b>{attribute.GroupFa}</b>", captionHtml, StringComparison.Ordinal);
            }
        }
    }

    // -----------------------------------------------------------------------
    // M1 — a custom-text select value on the storefront PDP keeps its text as displayValue
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task StorefrontPdp_CustomSelectValue_KeepsCustomTextAsDisplayValueAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100033);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        const string customBrand = "برند دلخواه";

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "PDP custom select", fixture.LeafId),
                "structuredAttributeValues",
                Rows(
                    fixture,
                    Row("brand", customText: customBrand),
                    Row("color", optionCode: fixture.ColorOptionCode))));

        using var anon = _factory.CreateClient();
        var (status, body) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products/{productId}");

        Assert.True(status == HttpStatusCode.OK, $"PDP read failed with {(int)status}: {body}");

        var items = body.GetProperty("globalSpecificationGroups").EnumerateArray()
            .SelectMany(group => group.GetProperty("items").EnumerateArray())
            .ToList();

        var brandItem = items.Single(item => item.GetProperty("attributeCode").GetString() == "brand");
        Assert.Equal(customBrand, brandItem.GetProperty("displayValue").GetString());
        Assert.False(
            brandItem.TryGetProperty("optionLabelFa", out var optionLabel) && optionLabel.ValueKind != JsonValueKind.Null,
            $"a custom-text select must not carry an option label: {brandItem}");

        var colorItem = items.Single(item => item.GetProperty("attributeCode").GetString() == "color");
        Assert.False(string.IsNullOrWhiteSpace(colorItem.GetProperty("displayValue").GetString()));
    }

    // -----------------------------------------------------------------------
    // M2 — relinking to a leaf with AllowCustomAttributes=false clears stale custom specifications
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Relink_ToLeafDisallowingCustom_ClearsStaleCustomSpecificationsAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100034);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var otherProductsId = await OtherProductsIdAsync();

        var productId = await CreateProductExpectCreatedAsync(
            merchant,
            With(
                ProductBody(categoryId, "Relink clears custom", otherProductsId),
                "customSpecifications",
                Specs(2)));

        var (status, body) = await PatchProductAsync(
            merchant,
            productId,
            new Dictionary<string, object?>
            {
                ["globalCategoryId"] = fixture.LeafId,
                ["structuredAttributeValues"] = Rows(fixture),
            });

        Assert.True(status == HttpStatusCode.OK, $"relink failed with {(int)status}: {body}");
        Assert.Equal(0, body.GetProperty("customSpecifications").GetArrayLength());

        await using var conn = OpenDb();
        Assert.Equal(
            0L,
            await CountAsync(
                conn,
                """SELECT count(*) FROM "ProductCustomSpecifications" WHERE "ProductId" = @id""",
                ("id", productId)));
        Assert.Equal(
            fixture.LeafId,
            await ScalarAsync<Guid>(
                conn,
                """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
                ("id", productId)));

        using var anon = _factory.CreateClient();
        var (pdpStatus, pdp) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products/{productId}");
        Assert.True(pdpStatus == HttpStatusCode.OK, $"PDP read failed with {(int)pdpStatus}: {pdp}");
        Assert.Equal(0, pdp.GetProperty("customSpecifications").GetArrayLength());
    }

    // -----------------------------------------------------------------------
    // §3.6 — draft globalCategoryId create/update/merge/complete wiring
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task Draft_GlobalCategoryId_ValidatedOnUpdate_CarriedThroughMerge_AndCompleteAsync()
    {
        var fixture = await FixtureAsync();
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997100035);
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.ChannelIngestion);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var otherProductsId = await OtherProductsIdAsync();

        var targetId = await InsertReadyDraftAsync(merchant.TenantId, categoryId: null, globalCategoryId: null, "پیش‌نویس هدف");
        var sourceId = await InsertReadyDraftAsync(merchant.TenantId, categoryId: categoryId, globalCategoryId: otherProductsId, "پیش‌نویس مبنا");

        // PATCH sets the additive global leaf next to the untouched legacy category id.
        var (patchStatus, patched) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/channel/drafts/{targetId}",
            new Dictionary<string, object?>
            {
                ["categoryId"] = categoryId,
                ["globalCategoryId"] = fixture.LeafId,
            });
        Assert.True(patchStatus == HttpStatusCode.OK, $"draft patch failed with {(int)patchStatus}: {patched}");
        Assert.Equal(fixture.LeafId, patched.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal(categoryId, patched.GetProperty("categoryId").GetGuid());

        // Omitted globalCategoryId stays unchanged.
        var (titleStatus, retitled) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/channel/drafts/{targetId}",
            new Dictionary<string, object?> { ["title"] = "پیش‌نویس هدف ویرایش‌شده" });
        Assert.True(titleStatus == HttpStatusCode.OK, $"draft retitle failed with {(int)titleStatus}: {retitled}");
        Assert.Equal(fixture.LeafId, retitled.GetProperty("globalCategoryId").GetGuid());

        // Non-leaf and unknown ids are rejected, and the stored link is untouched.
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/channel/drafts/{targetId}",
                new Dictionary<string, object?> { ["globalCategoryId"] = fixture.ParentId }),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/channel/drafts/{targetId}",
                new Dictionary<string, object?> { ["globalCategoryId"] = Guid.NewGuid() }),
            HttpStatusCode.NotFound,
            "global_category_not_found");

        await using (var conn = OpenDb())
        {
            Assert.Equal(
                fixture.LeafId,
                await ScalarAsync<Guid>(
                    conn,
                    """SELECT "GlobalCategoryId" FROM "ProductDrafts" WHERE "Id" = @id""",
                    ("id", targetId)));
        }

        // Merge carries the source global leaf into a target that has none.
        var mergeTargetId = await InsertReadyDraftAsync(merchant.TenantId, categoryId: categoryId, globalCategoryId: null, "هدف ادغام");
        var mergeSourceId = await InsertReadyDraftAsync(merchant.TenantId, categoryId: null, globalCategoryId: otherProductsId, "منبع ادغام");

        var (mergeStatus, merged) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/channel/drafts/merge",
            new Dictionary<string, object?> { ["sourceId"] = mergeSourceId, ["targetId"] = mergeTargetId });
        Assert.True(mergeStatus == HttpStatusCode.OK, $"draft merge failed with {(int)mergeStatus}: {merged}");
        Assert.Equal(otherProductsId, merged.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal(categoryId, merged.GetProperty("categoryId").GetGuid());

        await using (var conn = OpenDb())
        {
            Assert.Equal(
                ProductDraft.StatusMerged,
                await ScalarAsync<string>(
                    conn,
                    """SELECT "Status" FROM "ProductDrafts" WHERE "Id" = @id""",
                    ("id", mergeSourceId)));
        }

        // Complete turns the merged draft into a product linked to the draft's global leaf.
        var (completeStatus, completed) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/channel/drafts/complete",
            new Dictionary<string, object?> { ["ids"] = new[] { mergeTargetId } });
        Assert.True(completeStatus == HttpStatusCode.OK, $"draft complete failed with {(int)completeStatus}: {completed}");
        Assert.Equal(0, completed.GetProperty("failed").GetArrayLength());
        var productId = completed.GetProperty("completed")[0].GetProperty("productId").GetGuid();

        var product = await GetProductAsync(merchant, productId);
        Assert.Equal(otherProductsId, product.GetProperty("globalCategoryId").GetGuid());

        // A draft whose global leaf is no longer selectable fails completion with the contract code.
        var badDraftId = await InsertReadyDraftAsync(merchant.TenantId, categoryId: categoryId, globalCategoryId: fixture.ParentId, "پیش‌نویس نامعتبر");
        var (badStatus, badBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/channel/drafts/complete",
            new Dictionary<string, object?> { ["ids"] = new[] { badDraftId } });
        Assert.True(badStatus == HttpStatusCode.OK, $"batch complete failed with {(int)badStatus}: {badBody}");
        Assert.Equal(0, badBody.GetProperty("completed").GetArrayLength());
        Assert.Equal("global_category_not_selectable", badBody.GetProperty("failed")[0].GetProperty("errorCode").GetString());

        await using (var conn = OpenDb())
        {
            Assert.Equal(
                ProductDraft.StatusReady,
                await ScalarAsync<string>(
                    conn,
                    """SELECT "Status" FROM "ProductDrafts" WHERE "Id" = @id""",
                    ("id", badDraftId)));
        }
    }

    private static int _draftMessageSeq = 500_000;

    private async Task<Guid> InsertReadyDraftAsync(
        Guid tenantId,
        Guid? categoryId,
        Guid? globalCategoryId,
        string title)
    {
        var id = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        // Merges keep min(target, source) as FirstMessageId and (TenantId, SourceChatId, FirstMessageId)
        // is unique across all statuses, so seeded drafts must receive monotonically increasing ids.
        var firstMessageId = Interlocked.Increment(ref _draftMessageSeq);

        await using var conn = OpenDb();
        await ExecuteAsync(
            conn,
            """
            INSERT INTO "ProductDrafts"
                ("Id","CreatedAt","UpdatedAt","TenantId","SessionId","SourceChatId","SourceMessageIds",
                 "FirstMessageId","Caption","MediaJson","Title","Price","CategoryId","GlobalCategoryId","Status","ExpiresAt")
            VALUES
                (@id,@now,@now,@tenant,@session,@chat,ARRAY[@msg]::integer[],
                 @msg,@caption,'[]'::jsonb,@title,1000,@category,@global,'ready',@expires)
            """,
            ("id", id),
            ("now", now),
            ("tenant", tenantId),
            ("session", Guid.NewGuid()),
            ("chat", -5550000000L),
            ("msg", firstMessageId),
            ("caption", title),
            ("title", title),
            ("category", categoryId),
            ("global", globalCategoryId),
            ("expires", now.AddHours(24)));

        return id;
    }

    private async Task<Guid> OtherProductsIdAsync()
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.GlobalCategories.AsNoTracking()
            .Where(category => category.Slug == _otherProductsSlug)
            .Select(category => category.Id)
            .SingleAsync();
    }

    private async Task<TaxFixture> FixtureAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var leaf = await db.GlobalCategories.AsNoTracking().SingleAsync(category => category.Slug == _womenCoatsSlug);
        Assert.NotNull(leaf.ParentId);
        Assert.False(await db.GlobalCategories.AnyAsync(child => child.ParentId == leaf.Id));

        var attributes = await db.GlobalCategoryAttributes.AsNoTracking()
            .Where(attribute => attribute.CategoryId == leaf.Id)
            .OrderBy(attribute => attribute.SortOrder)
            .ThenBy(attribute => attribute.Code)
            .ToListAsync();

        var brand = attributes.Single(attribute =>
            attribute.Code == "brand" && attribute.DataType == "select" && attribute.AllowCustom);
        var color = attributes.Single(attribute =>
            attribute.Code == "color" && attribute.DataType == "select" && !attribute.AllowCustom);
        Assert.Equal("color", color.Code);
        Assert.Contains(attributes, attribute => attribute.IsRequired);

        var requiredRows = new List<Dictionary<string, object?>>();
        foreach (var attribute in attributes.Where(attribute => attribute.IsRequired))
        {
            requiredRows.Add(await SampleRowAsync(db, attribute));
        }

        var brandOptionCode = await db.GlobalAttributeOptions.AsNoTracking()
            .Where(option => option.AttributeId == brand.Id)
            .OrderBy(option => option.SortOrder)
            .Select(option => option.Code)
            .FirstOrDefaultAsync();
        var colorOptionCode = await db.GlobalAttributeOptions.AsNoTracking()
            .Where(option => option.AttributeId == color.Id)
            .OrderBy(option => option.SortOrder)
            .Select(option => option.Code)
            .FirstOrDefaultAsync();
        Assert.False(string.IsNullOrEmpty(brandOptionCode));
        Assert.False(string.IsNullOrEmpty(colorOptionCode));

        var rootId = leaf.Id;
        var parentId = leaf.ParentId;
        while (parentId is { } currentParentId)
        {
            rootId = currentParentId;
            parentId = await db.GlobalCategories.AsNoTracking()
                .Where(category => category.Id == currentParentId)
                .Select(category => category.ParentId)
                .SingleAsync();
        }

        return new TaxFixture(
            leaf.Id,
            leaf.ParentId.Value,
            rootId,
            brand.Id,
            brandOptionCode!,
            color.Id,
            colorOptionCode!,
            requiredRows);
    }

    private static async Task<Dictionary<string, object?>> SampleRowAsync(CrmDbContext db, GlobalCategoryAttribute attribute)
    {
        var row = new Dictionary<string, object?> { ["attributeCode"] = attribute.Code };
        switch (attribute.DataType)
        {
            case "select":
                var optionCode = await db.GlobalAttributeOptions.AsNoTracking()
                    .Where(option => option.AttributeId == attribute.Id)
                    .OrderBy(option => option.SortOrder)
                    .Select(option => option.Code)
                    .FirstOrDefaultAsync();
                Assert.False(string.IsNullOrEmpty(optionCode), $"required select attribute '{attribute.Code}' has no options");
                row["optionCode"] = optionCode;
                break;
            case "number":
                row["numberValue"] = 5m;
                break;
            case "boolean":
                row["booleanValue"] = true;
                break;
            case "text":
                row["textValue"] = "ok";
                break;
            default:
                throw new InvalidOperationException($"unexpected attribute data type '{attribute.DataType}'");
        }

        return row;
    }

    private static List<Dictionary<string, object?>> Rows(
        TaxFixture fixture,
        params Dictionary<string, object?>[] overrides)
    {
        var rows = fixture.RequiredRows.Select(row => new Dictionary<string, object?>(row)).ToList();
        foreach (var extra in overrides)
        {
            var code = (string)extra["attributeCode"]!;
            rows.RemoveAll(row => (string)row["attributeCode"]! == code);
            rows.Add(extra);
        }

        return rows;
    }

    private static Dictionary<string, object?> Row(string attributeCode, string? optionCode = null, string? customText = null)
    {
        var row = new Dictionary<string, object?> { ["attributeCode"] = attributeCode };
        if (optionCode is not null)
        {
            row["optionCode"] = optionCode;
        }

        if (customText is not null)
        {
            row["customText"] = customText;
        }

        return row;
    }

    private static List<Dictionary<string, object?>> Specs(int count) =>
        Enumerable.Range(1, count)
            .Select(index => new Dictionary<string, object?>
            {
                ["title"] = $"ویژگی {index}",
                ["value"] = $"مقدار {index}",
            })
            .ToList();

    private static Dictionary<string, object?> ProductBody(
        Guid categoryId,
        string name,
        Guid? globalCategoryId = null,
        decimal price = 1000m,
        int stock = 5,
        bool isActive = true)
    {
        var body = new Dictionary<string, object?>
        {
            ["categoryId"] = categoryId,
            ["name"] = name,
            ["nameEn"] = null,
            ["description"] = null,
            ["price"] = price,
            ["stock"] = stock,
            ["isActive"] = isActive,
        };

        if (globalCategoryId is not null)
        {
            body["globalCategoryId"] = globalCategoryId;
        }

        return body;
    }

    private static Dictionary<string, object?> With(Dictionary<string, object?> source, string key, object? value)
    {
        var copy = new Dictionary<string, object?>(source) { [key] = value };
        return copy;
    }

    private static async Task<Guid> CreateMerchantCategoryAsync(MerchantTestClient merchant)
    {
        var slug = $"vc-{Guid.NewGuid():N}"[..16];
        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/categories",
            new Dictionary<string, object?> { ["name"] = slug, ["slug"] = slug, ["isActive"] = true });
        Assert.True(status == HttpStatusCode.Created, $"category create failed with {(int)status}: {body}");
        return body.GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductExpectCreatedAsync(
        MerchantTestClient merchant,
        Dictionary<string, object?> body)
    {
        var (status, responseBody) = await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", body);
        Assert.True(status == HttpStatusCode.Created, $"product create failed with {(int)status}: {responseBody}");
        return responseBody.GetProperty("id").GetGuid();
    }

    private static Task<(HttpStatusCode Status, JsonElement Body)> PatchProductAsync(
        MerchantTestClient merchant,
        Guid productId,
        Dictionary<string, object?> body) =>
        SendAsync(merchant.Client, HttpMethod.Patch, $"/api/v1/merchant/products/{productId}", body);

    private static async Task<JsonElement> GetProductAsync(MerchantTestClient merchant, Guid productId)
    {
        var (status, body) = await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/merchant/products/{productId}");
        Assert.True(status == HttpStatusCode.OK, $"product read failed with {(int)status}: {body}");
        return body;
    }

    private static async Task<(HttpStatusCode Status, JsonElement Body)> SendAsync(
        HttpClient client,
        HttpMethod method,
        string url,
        object? payload = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (payload is not null)
        {
            request.Content = JsonContent.Create(payload, options: _web);
        }

        using var response = await client.SendAsync(request);
        var raw = await response.Content.ReadAsStringAsync();
        if (string.IsNullOrWhiteSpace(raw))
        {
            return (response.StatusCode, default);
        }

        using var document = JsonDocument.Parse(raw);
        return (response.StatusCode, document.RootElement.Clone());
    }

    private static void AssertError(
        (HttpStatusCode Status, JsonElement Body) response,
        HttpStatusCode expectedStatus,
        string expectedCode)
    {
        Assert.True(
            response.Status == expectedStatus,
            $"expected HTTP {(int)expectedStatus} got {(int)response.Status}: {response.Body}");
        Assert.Equal(JsonValueKind.Object, response.Body.ValueKind);
        Assert.True(
            response.Body.TryGetProperty("code", out var code),
            $"missing code member in error body: {response.Body}");
        Assert.Equal(expectedCode, code.GetString());
    }

    private static JsonElement FindStructuredValue(JsonElement product, string attributeCode)
    {
        Assert.True(
            product.TryGetProperty("structuredAttributeValues", out var values) && values.ValueKind == JsonValueKind.Array,
            $"product has no structuredAttributeValues: {product}");
        foreach (var value in values.EnumerateArray())
        {
            if (value.GetProperty("attributeCode").GetString() == attributeCode)
            {
                return value.Clone();
            }
        }

        throw new InvalidOperationException($"structured value '{attributeCode}' not found in {product}");
    }

    private static List<Guid> ProductIds(JsonElement page) =>
        page.GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("id").GetGuid())
            .ToList();

    private NpgsqlConnection OpenDb()
    {
        var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests);
        connection.Open();
        return connection;
    }

    private static async Task<T> ScalarAsync<T>(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in arguments)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        var result = await command.ExecuteScalarAsync();
        if (result is null || result is DBNull)
        {
            throw new InvalidOperationException($"expected a {typeof(T).Name} scalar but the query returned NULL");
        }

        if (result is T typed)
        {
            return typed;
        }

        if (typeof(T) == typeof(Guid))
        {
            return (T)(object)Guid.Parse(Convert.ToString(result, CultureInfo.InvariantCulture)!);
        }

        return (T)Convert.ChangeType(result, typeof(T), CultureInfo.InvariantCulture);
    }

    private static async Task<long> CountAsync(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments) =>
        await ScalarAsync<long>(connection, sql, arguments);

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
