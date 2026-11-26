# Add a configurable retry policy

Request ID: AEW-DEMO-01

The synthetic notification service should retry transient delivery failures when an operator opts in.
Keep the default at one attempt, validate an allowed range of 1–5 attempts, and propagate permanent
failures and cancellation without retrying. Emit attempt and retry events with attempt numbers.
Cover the default, recovery, exhaustion, permanent failure, and cancellation in the local checks.
No new dependencies or external network calls.
