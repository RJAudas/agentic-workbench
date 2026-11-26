using NotificationService;

internal static class RetryChecks
{
    internal static async Task RunAsync()
    {
        var attempts = 0;
        try
        {
            await new NotificationSender().SendAsync(_ =>
            {
                attempts++;
                throw new TransientDeliveryException("service unavailable");
            });
            throw new InvalidOperationException("Transient failure must surface by default.");
        }
        catch (TransientDeliveryException) when (attempts == 1) { }
    }
}
