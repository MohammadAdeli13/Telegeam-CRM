using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Creates a saved delivery address for an already signed-in customer through the public storefront API.
/// W4-2 makes an address mandatory for every physical shipping method (and for an order with no shipping
/// method at all), so tests that only care about another rule still need a real <c>AddressId</c>.
/// W5-2 makes <c>phone</c> optional on the address: it is omitted unless a caller explicitly passes one.
/// </summary>
public static class CustomerAddressTestData
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    public static async Task<Guid> CreateAsync(
        HttpClient client,
        string shopSlug,
        string city = "تهران",
        string? phone = null)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["title"] = "خانه",
            ["recipientName"] = "گیرنده آزمایشی",
            ["province"] = city,
            ["city"] = city,
            ["addressLine"] = "خیابان آزمایشی",
            ["plaque"] = "1",
        };

        if (!string.IsNullOrWhiteSpace(phone))
        {
            body["phone"] = phone;
        }

        var response = await client.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/addresses", UriKind.Relative),
            body);

        if (response.StatusCode != HttpStatusCode.Created)
        {
            throw new InvalidOperationException(
                $"Address creation failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
        }

        var created = await response.Content.ReadFromJsonAsync<AddressDto>(_json)
            ?? throw new InvalidOperationException("Address creation returned an empty body.");

        return created.Id;
    }

    private sealed record AddressDto(Guid Id);
}
