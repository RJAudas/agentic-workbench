using NotificationService;

internal static class RetryChecks
{
    internal static async Task RunAsync()
    {
        var attempts = 0;
        Task FailsTransiently(CancellationToken _)
        {
            attempts++;
            throw new TransientDeliveryException("service unavailable");
        }

        await ExpectAsync<TransientDeliveryException>(() => new NotificationSender().SendAsync(FailsTransiently));
        Check(attempts == 1, "The default is one attempt.");

        attempts = 0;
        var events = new List<DeliveryEvent>();
        await new NotificationSender(events.Add, maxAttempts: 2).SendAsync(token =>
            ++attempts == 1 ? Task.FromException(new TransientDeliveryException("retry once")) : Task.CompletedTask);
        Check(attempts == 2, "A transient failure recovers on the second attempt.");
        Check(events.SequenceEqual(new[] { new DeliveryEvent("attempt", 1), new DeliveryEvent("retry", 1), new DeliveryEvent("attempt", 2) }),
            "Retry telemetry is ordered.");

        attempts = 0;
        await ExpectAsync<TransientDeliveryException>(() => new NotificationSender(maxAttempts: 3).SendAsync(FailsTransiently));
        Check(attempts == 3, "The configured limit is respected.");

        attempts = 0;
        await ExpectAsync<InvalidOperationException>(() => new NotificationSender(maxAttempts: 3).SendAsync(_ =>
        {
            attempts++;
            throw new InvalidOperationException("permanent");
        }));
        Check(attempts == 1, "Permanent failures are not retried.");

        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await ExpectAsync<OperationCanceledException>(() =>
            new NotificationSender(maxAttempts: 3).SendAsync(_ => throw new InvalidOperationException("should not run"), cancellation.Token));
        await ExpectAsync<ArgumentOutOfRangeException>(() => new NotificationSender(maxAttempts: 0).SendAsync(FailsTransiently));
    }

    private static async Task ExpectAsync<T>(Func<Task> action) where T : Exception
    {
        try { await action(); }
        catch (T) { return; }
        throw new InvalidOperationException("Expected " + typeof(T).Name);
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
