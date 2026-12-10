using System.Reflection;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Regression guard for the CWE-532 requirement in v0.3.0-b7 §1.3: the prepared-share transport must
/// never let the framework's HttpClient logging handlers see
/// <c>https://api.telegram.org/bot{token}/savePreparedInlineMessage</c>. If someone deletes the
/// <c>RemoveAllLoggers()</c> call, this test fails instead of the token quietly landing in the log.
/// </summary>
public sealed class V030b7HttpClientLoggingTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V030b7HttpClientLoggingTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public void PreparedShareClient_HasNoFrameworkLoggingHandlers()
    {
        var factory = _factory.Services.GetRequiredService<IHttpClientFactory>();
        using var client = factory.CreateClient("ITelegramPreparedMessageSender");

        var names = HandlerTypeNames(client);
        Assert.NotEmpty(names);
        Assert.DoesNotContain(names, name =>
            name.Contains("LoggingHttpMessageHandler", StringComparison.Ordinal) ||
            name.Contains("LoggingScopeHttpMessageHandler", StringComparison.Ordinal) ||
            name.Contains("Logging", StringComparison.Ordinal));
    }

    [Fact]
    public void ChatLookupClient_KeepsTheSameNoLoggingGuarantee()
    {
        var factory = _factory.Services.GetRequiredService<IHttpClientFactory>();
        using var client = factory.CreateClient("ITelegramChatLookup");

        var names = HandlerTypeNames(client);
        Assert.NotEmpty(names);
        Assert.DoesNotContain(names, name => name.Contains("Logging", StringComparison.Ordinal));
    }

    /// <summary>
    /// Walks the delegating handler chain behind an <see cref="HttpClient"/>. The framework's logging
    /// handlers are <see cref="DelegatingHandler"/> instances, so a walk that reaches the primary
    /// handler without seeing one proves the registration stripped them.
    /// </summary>
    private static List<string> HandlerTypeNames(HttpClient client)
    {
        var names = new List<string>();
        var field = typeof(HttpMessageInvoker).GetField("_handler", BindingFlags.Instance | BindingFlags.NonPublic);
        var handler = field?.GetValue(client) as HttpMessageHandler;
        while (handler is not null)
        {
            names.Add(handler.GetType().Name);
            handler = handler is DelegatingHandler delegating ? delegating.InnerHandler : null;
        }

        return names;
    }
}
