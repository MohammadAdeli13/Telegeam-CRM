using System.Text.Json;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Guards that the committed OpenAPI contract is codegen-ready with the <c>Bearer</c>
/// security scheme applied to every protected operation.
/// </summary>
public sealed class OpenApiContractTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public OpenApiContractTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task Document_DeclaresBearerScheme_AndRequiresItOnProtectedOperations()
    {
        using var scope = _factory.Services.CreateScope();
        var provider = scope.ServiceProvider
            .GetRequiredKeyedService<IOpenApiDocumentProvider>(OpenApiExporter.DocumentName);

        var document = await provider.GetOpenApiDocumentAsync(CancellationToken.None);

        using var buffer = new MemoryStream();
        await using (var writer = new StreamWriter(buffer, leaveOpen: true))
        {
            var jsonWriter = new Microsoft.OpenApi.OpenApiJsonWriter(writer);
            document.SerializeAsV31(jsonWriter);
            await jsonWriter.FlushAsync();
        }

        buffer.Position = 0;
        using var json = await JsonDocument.ParseAsync(buffer);

        var schemes = json.RootElement
            .GetProperty("components")
            .GetProperty("securitySchemes");

        Assert.True(schemes.TryGetProperty(OpenApiSetup.BearerSchemeName, out var bearer));
        Assert.Equal("http", bearer.GetProperty("type").GetString());
        Assert.Equal("bearer", bearer.GetProperty("scheme").GetString());

        // Genuinely anonymous operations (plus webhook validated by secret-token header).
        var anonymous = new HashSet<string>(StringComparer.Ordinal)
        {
            "POST /api/v1/auth/telegram",
            "GET /api/v1/health",
            "GET /api/v1/storefront/{shopSlug}",
            "GET /api/v1/storefront/{shopSlug}/shipping-methods",

            // v0.11.0 §4.2 (D2) additive chip groups route, anonymous in PR-1.
            "GET /api/v1/storefront/{shopSlug}/category-groups",
            "GET /api/v1/storefront/{shopSlug}/products",
            "GET /api/v1/storefront/{shopSlug}/products/{id}",
            "GET /api/v1/public/tma-redirect",
            // v0.3.0-b2 FR-10 — QR bytes encode an already-public deep link; WebView downloads them
            // without a bearer token, so the document must not claim a security requirement.
            "GET /api/v1/public/shops/{slug}/qr.svg",
            "GET /api/v1/public/shops/{slug}/qr.png",
            "GET /api/v1/public/shops/{slug}/products/{shortId}/qr.svg",
            "GET /api/v1/public/shops/{slug}/products/{shortId}/qr.png",
            "POST /api/v1/telegram/webhook",
            // v0.3.0-b7 §1.2/§2.1 — the share page is fetched by Telegram's crawler (no token can
            // exist there), the default icon must load unauthenticated, and /public/config exposes
            // only the runtime bot identity (never a secret).
            "GET /share/s/{slug}",
            "GET /share/assets/jaras-default.png",
            "GET /api/v1/public/config",
            // v0.3.5-a §B4 — the capability URL is the credential: the token is minted server-side and is
            // the only way to reach the bytes, so the operation itself declares no bearer requirement.
            "GET /api/v1/public/print-downloads/{token}",
            // v0.6.0-b2 §5.3 — same capability-URL model for digital goods: a 2-minute badge token is the credential,
            // the browser follows it without a bearer header, so the document must not claim one.
            "GET /api/v1/public/digital-downloads/{token}",
        };

        var missing = new List<string>();
        foreach (var path in json.RootElement.GetProperty("paths").EnumerateObject())
        {
            foreach (var operation in path.Value.EnumerateObject())
            {
                var key = $"{operation.Name.ToUpperInvariant()} {path.Name}";
                if (anonymous.Contains(key))
                {
                    continue;
                }

                if (!operation.Value.TryGetProperty("security", out var security) ||
                    security.GetArrayLength() == 0)
                {
                    missing.Add(key);
                }
            }
        }

        Assert.Empty(missing);
    }

    [Fact]
    public async Task Document_CreateCompareAtPriceIsOptional_WithoutChangingResponseOrPatchIntent()
    {
        using var scope = _factory.Services.CreateScope();
        var provider = scope.ServiceProvider
            .GetRequiredKeyedService<IOpenApiDocumentProvider>(OpenApiExporter.DocumentName);
        var document = await provider.GetOpenApiDocumentAsync(CancellationToken.None);

        using var buffer = new MemoryStream();
        await using (var writer = new StreamWriter(buffer, leaveOpen: true))
        {
            var jsonWriter = new Microsoft.OpenApi.OpenApiJsonWriter(writer);
            document.SerializeAsV31(jsonWriter);
            await jsonWriter.FlushAsync();
        }
        buffer.Position = 0;
        using var json = await JsonDocument.ParseAsync(buffer);
        var schemas = json.RootElement.GetProperty("components").GetProperty("schemas");
        var create = schemas.GetProperty("CreateProductRequest");
        var required = create.GetProperty("required").EnumerateArray().Select(value => value.GetString()).ToArray();

        // FR-5: regenerate contracts/openapi.json + frontend/src/types/api.d.ts, then remove the
        // product form's @ts-expect-error. Generated create clients must not need this legacy field.
        Assert.DoesNotContain("compareAtPrice", required);
        // PR-3: the legacy tenant category is gone and globalCategoryId is required.
        Assert.DoesNotContain("categoryId", required);
        Assert.DoesNotContain("categoryId", create.GetProperty("properties").EnumerateObject().Select(p => p.Name));
        Assert.Contains("globalCategoryId", required);
        AssertRequiredUuid(create, "globalCategoryId");
        Assert.Contains("price", required);
        Assert.Contains("stock", required);
        AssertNullableNumber(create, "compareAtPrice");

        var product = schemas.GetProperty("ProductDto");
        var productRequired = product.GetProperty("required").EnumerateArray().Select(value => value.GetString()).ToArray();
        Assert.Contains("compareAtPrice", productRequired);
        AssertNullableNumber(product, "compareAtPrice");
        Assert.DoesNotContain("categoryId", productRequired);
        Assert.DoesNotContain("categoryId", product.GetProperty("properties").EnumerateObject().Select(p => p.Name));
        Assert.Contains("globalCategoryId", productRequired);

        var update = schemas.GetProperty("UpdateProductRequest");
        var updateRequired = update.GetProperty("required").EnumerateArray().Select(value => value.GetString()).ToArray();
        Assert.DoesNotContain("compareAtPrice", updateRequired);
        Assert.DoesNotContain("clearCompareAtPrice", updateRequired);
        Assert.DoesNotContain("categoryId", updateRequired);
        Assert.DoesNotContain("categoryId", update.GetProperty("properties").EnumerateObject().Select(p => p.Name));
        Assert.Contains("globalCategoryId", updateRequired);
        AssertRequiredUuid(update, "globalCategoryId");
        AssertNullableNumber(update, "compareAtPrice");
        Assert.Contains("boolean", update.GetProperty("properties").GetProperty("clearCompareAtPrice")
            .GetProperty("type").EnumerateArray().Select(value => value.GetString()));

        var schemaNames = schemas.EnumerateObject().Select(property => property.Name).ToArray();
        Assert.DoesNotContain("CategoryDto", schemaNames);
        Assert.DoesNotContain(schemaNames, name => name.Contains("SpecificationTemplate", StringComparison.Ordinal));
        Assert.DoesNotContain(schemaNames, name => name is "ProductSpecificationDto" or "CategorySpecificationDefinitionDto");
    }

    private static void AssertRequiredUuid(JsonElement schema, string property)
    {
        var propertySchema = schema.GetProperty("properties").GetProperty(property);
        Assert.Equal("string", propertySchema.GetProperty("type").GetString());
        Assert.Equal("uuid", propertySchema.GetProperty("format").GetString());
    }


    private static void AssertNullableNumber(JsonElement schema, string property)
    {
        var types = schema.GetProperty("properties").GetProperty(property).GetProperty("type")
            .EnumerateArray().Select(value => value.GetString()).ToArray();
        Assert.Contains("number", types);
        Assert.Contains("null", types);
    }

    [Fact]
    public async Task Document_CoversTheWholeP2BackendSurface()
    {
        using var scope = _factory.Services.CreateScope();
        var provider = scope.ServiceProvider
            .GetRequiredKeyedService<IOpenApiDocumentProvider>(OpenApiExporter.DocumentName);

        var document = await provider.GetOpenApiDocumentAsync(CancellationToken.None);

        using var buffer = new MemoryStream();
        await using (var writer = new StreamWriter(buffer, leaveOpen: true))
        {
            var jsonWriter = new Microsoft.OpenApi.OpenApiJsonWriter(writer);
            document.SerializeAsV31(jsonWriter);
            await jsonWriter.FlushAsync();
        }

        buffer.Position = 0;
        using var json = await JsonDocument.ParseAsync(buffer);

        var paths = json.RootElement.GetProperty("paths").EnumerateObject()
            .Select(p => p.Name)
            .ToHashSet(StringComparer.Ordinal);

        string[] expected =
        [
            "/api/v1/merchant/shop",
            "/api/v1/merchant/shop/logo",
            "/api/v1/merchant/shop/default-product-image",
            "/api/v1/merchant/shop/currency-change-preview",
            "/api/v1/merchant/shop/change-currency",
            "/api/v1/merchant/shipping-methods",
            "/api/v1/merchant/shipping-methods/{id}",

            "/api/v1/merchant/products",
            "/api/v1/merchant/products/{id}",
            "/api/v1/merchant/products/{id}/stock-adjust",
            "/api/v1/merchant/taxonomy/used-categories",
            "/api/v1/merchant/products/{productId}/images",
            "/api/v1/merchant/products/{productId}/images/{imageId}",
            "/api/v1/merchant/products/{productId}/images/{imageId}/primary",
            "/api/v1/merchant/customers",
            "/api/v1/merchant/customers/{id}",
            "/api/v1/merchant/customers/{id}/orders",
            "/api/v1/merchant/customers/{id}/refresh-telegram",
            "/api/v1/merchant/customers/{id}/tags",
            "/api/v1/merchant/customers/{id}/tags/{tagId}",
            "/api/v1/merchant/tags",
            "/api/v1/merchant/tags/{id}",
            "/api/v1/merchant/settings",
            "/api/v1/merchant/orders",
            "/api/v1/merchant/orders/{id}",
            "/api/v1/merchant/orders/{id}/status",
            "/api/v1/merchant/orders/{id}/payment-decision",
            "/api/v1/merchant/orders/{id}/history",
            "/api/v1/storefront/{shopSlug}",
            "/api/v1/storefront/{shopSlug}/shipping-methods",

            "/api/v1/storefront/{shopSlug}/category-groups",
            "/api/v1/storefront/{shopSlug}/products",
            "/api/v1/storefront/{shopSlug}/products/{id}",
            "/api/v1/storefront/{shopSlug}/addresses",
            "/api/v1/storefront/{shopSlug}/addresses/{id}",
            "/api/v1/storefront/{shopSlug}/addresses/{id}/default",
            "/api/v1/storefront/{shopSlug}/cart/validate",
            "/api/v1/storefront/{shopSlug}/orders",
            "/api/v1/storefront/{shopSlug}/orders/{id}",
            "/api/v1/storefront/{shopSlug}/orders/{id}/receipt",
            "/api/v1/storefront/{shopSlug}/orders/{id}/cancel",
            "/api/v1/public/tma-redirect",
            "/api/v1/telegram/webhook",
        ];

        var absent = expected.Where(p => !paths.Contains(p)).ToList();
        Assert.Empty(absent);

        // PR-3 legacy tenant categories and flat storefront category endpoints are gone from the contract.
        Assert.DoesNotContain("/api/v1/merchant/categories", paths);
        Assert.DoesNotContain("/api/v1/merchant/categories/{id}", paths);
        Assert.DoesNotContain("/api/v1/storefront/{shopSlug}/categories", paths);
        Assert.Contains("/api/v1/merchant/products/discount", paths);
    }
}
