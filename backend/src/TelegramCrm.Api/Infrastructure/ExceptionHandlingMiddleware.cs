using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Translates domain and infrastructure exceptions into RFC 7807 ProblemDetails with a
/// machine-readable <c>code</c> (contract v1.2 §4). Cross-tenant access is never a 403:
/// the query filter simply returns nothing, so the caller sees 404.
/// </summary>
public sealed partial class ExceptionHandlingMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<ExceptionHandlingMiddleware> _logger;

    public ExceptionHandlingMiddleware(RequestDelegate next, ILogger<ExceptionHandlingMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await _next(context);
        }
        catch (Exception ex)
        {
            await WriteProblemAsync(context, ex);
        }
    }

    private async Task WriteProblemAsync(HttpContext context, Exception exception)
    {
        if (context.Response.HasStarted)
        {
            LogResponseAlreadyStarted(exception);
            return;
        }

        var (status, code, title, extensions) = Map(exception);

        if (status >= StatusCodes.Status500InternalServerError)
        {
            LogUnhandledException(exception, code);
        }
        else
        {
            LogRequestFailed(code, status);
        }

        var problem = new ProblemDetails
        {
            Status = status,
            Title = title,
            Detail = status >= StatusCodes.Status500InternalServerError ? null : exception.Message,
            Instance = context.Request.Path,
        };

        // A dead-token body must not echo the token: the request path carries it, and error bodies are the artefact
        // that proxies and log aggregators keep. Dropping `instance` here also makes the four death causes one body (§4.4).
        if (string.Equals(code, "invitation_invalid_or_expired", StringComparison.Ordinal))
        {
            problem.Instance = null;
        }

        problem.Extensions["code"] = code;

        // v0.8.0-contract §4.4's envelope: the wave's new codes carry their machine-readable members under a single
        // `details` object, so one client branch reads them. Every pre-existing code keeps today's flat shape, because
        // shipped clients already parse it.
        if (_nestedDetailCodes.Contains(code) && extensions.Count > 0)
        {
            problem.Extensions["details"] = extensions;
        }
        else
        {
            foreach (var (key, value) in extensions)
            {
                problem.Extensions[key] = value;
            }
        }

        context.Response.Clear();
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/problem+json";
        await context.Response.WriteAsJsonAsync(problem);
    }

    private static (int Status, string Code, string Title, Dictionary<string, object?> Extensions) Map(
        Exception exception) => exception switch
        {
            // v0.11.0 §6.3: a non-UUID globalCategoryId cannot be bound by the framework (JSON body or
            // query string). Left unmapped it surfaced as a 500 internal_error, but the contract is a
            // deterministic 422 invalid_global_category_id whichever surface carried the value.
            BadHttpRequestException badRequest when IsMalformedGlobalCategoryId(badRequest) => (
                StatusCodes.Status422UnprocessableEntity,
                "invalid_global_category_id",
                "Request could not be completed.",
                new Dictionary<string, object?>()),

            InvalidOrderStatusTransitionException invalid => (
                StatusCodes.Status409Conflict,
                invalid.Code,
                "Invalid order status transition.",
                new Dictionary<string, object?> { ["currentStatus"] = invalid.From.ToString() }),

            NotFoundException notFound => (
                StatusCodes.Status404NotFound,
                notFound.Code,
                "Resource not found.",
                new Dictionary<string, object?>()),

            DomainException domain => (
                StatusFor(domain.Code),
                domain.Code,
                "Request could not be completed.",
                new Dictionary<string, object?>(domain.Details)),

            TenantIsolationException => (
                StatusCodes.Status403Forbidden,
                "tenant_isolation_violation",
                "Tenant isolation violation.",
                new Dictionary<string, object?>()),

            UnauthorizedAccessException => (
                StatusCodes.Status403Forbidden,
                "forbidden",
                "Forbidden.",
                new Dictionary<string, object?>()),

            _ => (
                StatusCodes.Status500InternalServerError,
                "internal_error",
                "An unexpected error occurred.",
                new Dictionary<string, object?>()),
        };

    /// <summary>The codes whose machine-readable members live under a nested <c>details</c> object (§4.4).</summary>
    private static readonly HashSet<string> _nestedDetailCodes = new(StringComparer.Ordinal)
    {
        "validation_error",
        "permission_denied",
        "not_a_tenant_member",
        // v0.10.0 contract §4.4: the missing required attribute codes travel under `details` so the
        // attribute form can highlight every gap from one body.
        "taxonomy_attribute_required",
    };

    private static bool IsMalformedGlobalCategoryId(BadHttpRequestException exception)
    {
        for (Exception? current = exception; current is not null; current = current.InnerException)
        {
            if (current is JsonException json && IsGlobalCategoryIdJsonPath(json.Path))
            {
                return true;
            }
        }

        // Query-string binding failures carry the parameter name only in the framework message
        // ("Failed to bind parameter \"Guid? globalCategoryId\" from \"not-a-uuid\".").
        return exception.Message.Contains("globalCategoryId", StringComparison.Ordinal);
    }

    private static bool IsGlobalCategoryIdJsonPath(string? path) =>
        path is not null
        && (path.Equals("$.globalCategoryId", StringComparison.Ordinal)
            || path.StartsWith("$.globalCategoryId.", StringComparison.Ordinal)
            || path.StartsWith("$.globalCategoryId[", StringComparison.Ordinal));

    private static int StatusFor(string code) => code switch
    {
        // v0.10.0 contract §4.4: a seed disagreement is a server-side invariant break, never a client error.
        // v0.11.0 §6.3 adds the two startup guards of the post-seed pipeline: a missing proof row and a
        // failed zero-NULL proof both abort the host, so they can only surface as 5xx.
        "seeder_checksum_mismatch" or "taxonomy_seed_missing" or "taxonomy_backfill_incomplete"
            => StatusCodes.Status500InternalServerError,

        "validation_error"
            or "idempotency_key_required" or "invalid_status_filter" or "invalid_status" or "invalid_payment_method"
            or "invalid_payment_status_filter"
            or "idempotency_key_invalid" or "invalid_filter" or "feature_unknown" or "feature_dependency_unmet"
            or "import_too_large" or "import_invalid_file" or "invalid_mode"
            or "currency_change_requires_conversion_endpoint" or "currency_unchanged" or "unsupported_currency"
            or "invalid_conversion_mode" or "mode_not_supported_for_currency_pair" or "exchange_rate_required"
            or "invalid_exchange_rate" or "exchange_rate_not_allowed" or "acknowledge_no_conversion_required"
            or "invalid_rounding_step" or "currency_change_stale_preview" or "conversion_overflow"
            or "invalid_sort_by" or "invalid_shop_slug" or "delivery_address_required"
            or "invalid_compare_at_price" or "invalid_price_range" or "invalid_stock_filter"
            or "discount_target_required" or "discount_mode_invalid" or "discount_value_invalid"
            or "channel_reference_required" or "merge_invalid"
            => StatusCodes.Status400BadRequest,

        "init_data_missing" or "init_data_malformed" or "init_data_hash_missing" or
        "init_data_invalid_hash" or "init_data_auth_date_missing" or "init_data_expired" or
        "init_data_auth_date_in_future" or "webhook_secret_invalid" or
        "init_data_user_missing" or "init_data_user_malformed" or "bot_token_not_configured"
            => StatusCodes.Status401Unauthorized,

        "not_a_tenant_member" or "forbidden_role" or "feature_disabled" or "staff_access_expired" => StatusCodes.Status403Forbidden,

        // v0.8.0-contract §4.4: a member without the required code, the four invitation-death causes (one body, one
        // status), and the owner-plane 404. None may fall through to 422.
        "permission_denied" or "invitation_invalid_or_expired" => StatusCodes.Status403Forbidden,
        "not_found" or "variant_not_found" or "taxonomy_not_found" or "global_category_not_found" => StatusCodes.Status404NotFound,
        "already_shop_member" or "cannot_accept_own_invitation" or "staff_limit_reached"
            or "invitation_limit_reached" or "cannot_modify_owner" or "product_attribute_value_conflict"
            => StatusCodes.Status409Conflict,

        // v0.6.0-contract §7.3: a reminder for an in-stock product conflicts with the product's current state rather
        // than being malformed. A delisted product is a different answer (`product_not_available`, 422) — the client
        // must never render «موجود است» for something the shop has taken down. The 422 producers are
        // BackInStockService.SubscribeAsync (delisted product) and the checkout availability lookup in
        // StorefrontService.PlaceOrderAsync (a product filtered out by `IsActive`), so this mapping has both live
        // paths and is covered by V060BackInStockTests.Subscribe_OfADelistedProduct_IsA422ProductNotAvailable.
        "product_in_stock" => StatusCodes.Status409Conflict,

        "user_not_found" => StatusCodes.Status401Unauthorized,

        "slug_taken" or "invalid_status_transition" or "concurrency_conflict" or "insufficient_stock"
            or "category_in_use" or "product_in_use" or "customer_exists" or "tag_exists"
            or "payment_not_reviewable" or "receipt_upload_not_allowed" or "shop_limit_reached"
            or "category_parent_invalid" or "category_cycle_detected" or "category_depth_exceeded"
            or "category_has_children" or "sku_taken" or "coupon_code_taken"
            // v0.7.0 §1: variant_in_use (ordered/moved variant hard-delete) and attribute_code_taken
            // (second row with the same taxonomy attribute code on one variant) conflict like sku_taken.
            or "variant_in_use" or "attribute_code_taken" or "duplicate_variant_options"
            or "idempotency_key_reused" or "idempotency_conflict"
            or "bulk_atomic_rejected" or "tracking_import_rejected"
            or "channel_already_linked" or "draft_not_editable" or "session_not_open"
            => StatusCodes.Status409Conflict,

        // ADR-0011 §status mapping: coupon business validation failures are 422; only duplicate codes conflict.
        "coupon_not_found" or "coupon_inactive" or "coupon_not_started" or "coupon_expired"
            or "coupon_usage_limit_reached" or "coupon_min_order_not_met" or "coupon_invalid_value"
            or "coupon_invalid_window" or "coupon_usage_limit_invalid" or "coupon_code_whitespace"
            => StatusCodes.Status422UnprocessableEntity,

        "unsupported_media_type" => StatusCodes.Status415UnsupportedMediaType,

        "empty_file" or "file_too_large" or "invalid_alt_text" or "product_not_available"
            or "card_number_required" or "shipping_method_not_found" or "payment_method_not_enabled"
            or "invalid_share_kind" or "product_id_required" or "invalid_specification_template"
            // v0.7.0 §1/§3.1 variant guards: caps, duplicate axes/combinations, last-active,
            // image ownership and the digital mutual exclusion are all 422 domain failures.
            or "variant_limit_exceeded" or "variant_option_limit_exceeded" or "duplicate_option_name"
            or "duplicate_option_combination" or "last_active_variant" or "variant_image_not_owned"
            or "digital_product_variant_not_allowed" or "product_has_variants_digital_not_allowed"
            or "variant_label_required" or "variant_reorder_invalid"
            // v0.7.0 §2.1/§2.9 storefront + stock guards (PR-1 slice 2): a variant line that cannot be
            // resolved, or a product-level stock write against a variant-managed product, is a 422.
            or "variant_required" or "variant_not_applicable" or "variant_unavailable" or "variant_stock_managed"
            or "stock_managed_by_code_pool"
            // v0.10.0 contract §4.4 structured-specification + preset-axis guards: every one is a 422
            // domain failure (leaf-only link, cross-leaf/reference/type/required/unit violations,
            // duplicate axis codes in one variant payload).
            or "taxonomy_not_leaf" or "taxonomy_cross_leaf_attribute" or "taxonomy_invalid_option_code"
            or "taxonomy_wrong_data_type" or "taxonomy_attribute_required" or "taxonomy_unit_missing"
            or "variant_axis_duplicate"
            // v0.11.0 contract §6.3: the unified-taxonomy guards. Leaf selectability, custom-value
            // exclusivity, merchant custom-specification limits and the discount target conflict are all
            // malformed-request failures (422); only the missing target is a 400 (listed above).
            or "global_category_not_selectable" or "invalid_global_category_id" or "global_category_parent_not_allowed"
            or "custom_value_not_allowed" or "custom_value_too_long" or "custom_value_empty"
            or "custom_value_on_non_select" or "structured_value_ambiguous" or "structured_value_missing"
            or "custom_specs_not_allowed" or "custom_specs_too_many" or "custom_spec_title_invalid"
            or "custom_spec_value_invalid" or "duplicate_custom_spec_title" or "discount_target_conflict"
            => StatusCodes.Status422UnprocessableEntity,

        // ADR D-W2-3: token missing, unusable Mini App link configuration, or a failing Bot API call all
        // collapse into one code — the client's only correct reaction is the silent legacy fallback.
        // ADR-0008 §5: qr_unavailable is the same class of failure for the server-rendered QR (the Mini App link
        // cannot be built), and it is equally not the browser's fault.
        "channel_invalid" or "channel_not_configured" or "phone_required" or "invalid_phone"
            => StatusCodes.Status400BadRequest,
        "channel_not_found" => StatusCodes.Status404NotFound,
        "channel_permission_denied" => StatusCodes.Status403Forbidden,

        // v0.4.0-contract §5.2: publishing needs an active channel link; without one the request conflicts with the
        // shop's current state rather than being malformed.
        "channel_not_connected" => StatusCodes.Status409Conflict,
        "channel_send_failed" or "channel_partial_send_failed" => StatusCodes.Status502BadGateway,

        // v0.5.0: the Bot API could not be asked at all (timeout, transport error, unconfigured token). That is a
        // dependency failure, not the merchant's mistake — never report it as a bad handle or bad rights.
        "channel_lookup_unavailable" => StatusCodes.Status503ServiceUnavailable,

        "share_unavailable" or "qr_unavailable" => StatusCodes.Status503ServiceUnavailable,

        // v0.6.0-contract §6: the wishlist cap is a static quota, not a malformed request (ADR-0011: quota is 429).
        "favorite_limit_reached" => StatusCodes.Status429TooManyRequests,

        // v0.6.0-contract §8.2 endpoints 11–20: every digital-delivery failure here is a conflict with the order's or the
        // product's current state (not paid yet, delivery turned off, code already claimed, nothing delivered to resend),
        // never malformed input — a retry after the state changes is the correct client reaction (ADR-0011).
        "digital_delivery_not_paid" or "digital_delivery_disabled" or "digital_delivery_not_retryable"
            or "digital_code_claimed" or "digital_delivery_not_configured"
            => StatusCodes.Status409Conflict,

        // ADR-0011: a per-order resend quota is a 429; the body carries retryAfterSeconds. ADR-0020 D3 names the
        // resend quota `digital_resend_rate_limited` so it cannot be confused with the channel-publishing budget.
        "digital_resend_rate_limited" or "resend_rate_limited" or "channel_rate_limited"
            => StatusCodes.Status429TooManyRequests,

        // ADR-0020 D3: the two conditions the buyer can act on. `robot_blocked` = Telegram refuses this chat (the
        // customer blocked the bot); `telegram_unavailable` = the Bot API did not accept the send. Neither is a 5xx
        // for our own sake — one is a client-side state, the other an upstream dependency outage.
        "robot_blocked" => StatusCodes.Status403Forbidden,
        "telegram_unavailable" => StatusCodes.Status503ServiceUnavailable,

        _ => StatusCodes.Status422UnprocessableEntity,
    };

    [LoggerMessage(EventId = 1000, Level = LogLevel.Error, Message = "Unhandled exception after the response started.")]
    private partial void LogResponseAlreadyStarted(Exception exception);

    [LoggerMessage(EventId = 1001, Level = LogLevel.Error, Message = "Unhandled exception: {Code}")]
    private partial void LogUnhandledException(Exception exception, string code);

    [LoggerMessage(EventId = 1002, Level = LogLevel.Information, Message = "Request failed with {Code} ({Status}).")]
    private partial void LogRequestFailed(string code, int status);
}
