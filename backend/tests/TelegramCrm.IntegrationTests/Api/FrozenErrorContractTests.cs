using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>Released middleware code/status inventory; this table is deliberately not derived from production.</summary>
public sealed class FrozenErrorContractTests
{
    public static TheoryData<string, int> ReleasedCodes
    {
        get
        {
            var data = new TheoryData<string, int>();
            Add(400, "idempotency_key_required invalid_status_filter invalid_status invalid_payment_method invalid_payment_status_filter currency_change_requires_conversion_endpoint currency_unchanged unsupported_currency invalid_conversion_mode mode_not_supported_for_currency_pair exchange_rate_required invalid_exchange_rate exchange_rate_not_allowed acknowledge_no_conversion_required invalid_rounding_step currency_change_stale_preview conversion_overflow invalid_sort_by invalid_shop_slug delivery_address_required invalid_compare_at_price invalid_price_range");
            Add(401, "init_data_missing init_data_malformed init_data_hash_missing init_data_invalid_hash init_data_auth_date_missing init_data_expired init_data_auth_date_in_future webhook_secret_invalid init_data_user_missing init_data_user_malformed bot_token_not_configured user_not_found");
            Add(403, "not_a_tenant_member forbidden_role");
            Add(409, "slug_taken invalid_status_transition concurrency_conflict insufficient_stock category_in_use product_in_use customer_exists tag_exists payment_not_reviewable receipt_upload_not_allowed shop_limit_reached category_parent_invalid category_cycle_detected category_depth_exceeded category_has_children sku_taken");
            Add(415, "unsupported_media_type");
            Add(422, "empty_file file_too_large invalid_alt_text product_not_available card_number_required shipping_method_not_found payment_method_not_enabled invalid_share_kind product_id_required category_not_found");
            Add(503, "share_unavailable");
            return data;

            void Add(int status, string codes)
            {
                foreach (var code in codes.Split(' '))
                {
                    data.Add(code, status);
                }
            }
        }
    }

    [Theory]
    [MemberData(nameof(ReleasedCodes))]
    public async Task ReleasedDomainCodes_KeepTheirStatus(string code, int status) =>
        await AssertProblemAsync(new DomainException(code, "Expected domain failure."), status, code);

    [Theory]
    [InlineData("shop_not_found")]
    [InlineData("category_not_found")]
    [InlineData("product_not_found")]
    [InlineData("order_not_found")]
    [InlineData("customer_not_found")]
    [InlineData("address_not_found")]
    [InlineData("tag_not_found")]
    [InlineData("shipping_method_not_found")]
    [InlineData("image_not_found")]
    public async Task ResourceNotFound_Stays404(string code) =>
        await AssertProblemAsync(new NotFoundException(code, "Resource was not found."), 404, code);

    [Fact]
    public async Task NewTemplateCode_Is422_WithFieldErrors() =>
        await AssertProblemAsync(new DomainException("invalid_specification_template", "Invalid template.",
            new Dictionary<string, object?> { ["errors"] = new Dictionary<string, string[]> { ["specificationTemplate[0]"] = ["Invalid key."] } }),
            422, "invalid_specification_template");

    [Fact]
    public async Task UnknownException_Is500_WithoutInternalDetails()
    {
        var body = await AssertProblemAsync(new InvalidOperationException("secret database internals"), 500, "internal_error");
        Assert.DoesNotContain("secret", body, StringComparison.Ordinal);
    }

    private static async Task<string> AssertProblemAsync(Exception exception, int status, string code)
    {
        var context = new DefaultHttpContext();
        await using var body = new MemoryStream();
        context.Response.Body = body;
        var middleware = new ExceptionHandlingMiddleware(_ => Task.FromException(exception),
            NullLogger<ExceptionHandlingMiddleware>.Instance);
        await middleware.InvokeAsync(context);
        Assert.Equal(status, context.Response.StatusCode);
        body.Position = 0;
        using var reader = new StreamReader(body);
        var json = await reader.ReadToEndAsync();
        using var document = JsonDocument.Parse(json);
        Assert.Equal(code, document.RootElement.GetProperty("code").GetString());
        Assert.Equal(status, document.RootElement.GetProperty("status").GetInt32());
        if (code == "invalid_specification_template")
        {
            Assert.True(document.RootElement.GetProperty("errors").TryGetProperty("specificationTemplate[0]", out _));
        }
        return json;
    }
}
