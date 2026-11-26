using System.Net.NetworkInformation;
using NotificationService;

var events = new List<DeliveryEvent>();
await new NotificationSender(events.Add).SendAsync(_ => Task.CompletedTask);
if (!events.SequenceEqual(new[] { new DeliveryEvent("attempt", 1) }))
    throw new InvalidOperationException("Successful sends emit one attempt.");

await RetryChecks.RunAsync();
if (Environment.GetEnvironmentVariable("AEW_ISOLATED") == "1")
{
    if (File.Exists("/var/run/docker.sock") || Environment.GetEnvironmentVariable("OPENAI_API_KEY") is not null)
        throw new InvalidOperationException("Validation received a host capability.");
    if (NetworkInterface.GetAllNetworkInterfaces().Any(net => net.NetworkInterfaceType != NetworkInterfaceType.Loopback))
        throw new InvalidOperationException("Validation is expected to have only loopback networking.");
    try
    {
        File.WriteAllText("/source/aew-isolation-probe", "unexpected");
        throw new InvalidOperationException("The source mount is writable.");
    }
    catch (UnauthorizedAccessException) { }
    catch (IOException) { }
    Console.WriteLine("PASS container isolation");
}

Console.WriteLine("PASS notification service checks");
