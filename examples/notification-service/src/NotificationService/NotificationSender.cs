namespace NotificationService;

public sealed record DeliveryEvent(string Kind, int Attempt);

public sealed class TransientDeliveryException(string message) : Exception(message);

public sealed class NotificationSender(Action<DeliveryEvent>? observe = null)
{
    public async Task SendAsync(Func<CancellationToken, Task> deliver, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        observe?.Invoke(new DeliveryEvent("attempt", 1));
        await deliver(cancellationToken);
    }
}
