namespace NotificationService;

public sealed record DeliveryEvent(string Kind, int Attempt);

public sealed class TransientDeliveryException(string message) : Exception(message);

public sealed class NotificationSender(Action<DeliveryEvent>? observe = null, int maxAttempts = 1)
{
    private readonly int _maxAttempts = maxAttempts is >= 1 and <= 5
        ? maxAttempts
        : throw new ArgumentOutOfRangeException(nameof(maxAttempts));

    public async Task SendAsync(Func<CancellationToken, Task> deliver, CancellationToken cancellationToken = default)
    {
        for (var attempt = 1; ; attempt++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            observe?.Invoke(new DeliveryEvent("attempt", attempt));
            try
            {
                await deliver(cancellationToken);
                return;
            }
            catch (TransientDeliveryException) when (attempt < _maxAttempts)
            {
                cancellationToken.ThrowIfCancellationRequested();
                observe?.Invoke(new DeliveryEvent("retry", attempt));
            }
        }
    }
}
