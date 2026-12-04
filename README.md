# Hamster Error Tracking

Server-side error alerts for Node.js and Bun. Send errors to a Discord webhook, optionally mention a developer role for critical incidents, and plug in another notification channel through the same tracker. The package has zero runtime dependencies.

## Install

```sh
npm install hamster-error-tracking
# or
bun add hamster-error-tracking
```

The package targets Node.js 22.12+ and Bun. For Next.js on Vercel, use the Node.js runtime. For a local build, run `npm ci`, `bun run build`, and `npm pack`, then install the resulting `.tgz` by path.

## Configure Discord

1. In the target Discord channel, open **Edit Channel → Integrations → Webhooks**, create a webhook, and copy its URL. Save it as the server-only environment variable `DISCORD_WEBHOOK_URL`. On Vercel, set it for the intended deployment environment.
2. For developer pings, enable Discord Developer Mode, copy the Role ID from the server's role list, and set `DISCORD_DEVELOPER_ROLE_ID`. The role must be mentionable for the webhook to notify members, and members need access to the channel. Discord's notification settings can affect push delivery.
3. Send a test `critical` event to a designated test channel. Check the message, the role mention, and whether a member receives the notification. Send a regular `error` to verify that only critical events ping.

A regular Discord text channel works directly. For an existing thread, add `?thread_id=THREAD_ID` to the webhook URL. Keep the webhook URL in your secret store and use a fresh URL if it is exposed. [Discord Webhook API](https://docs.discord.com/developers/resources/webhook#execute-webhook) · [Allowed Mentions](https://docs.discord.com/developers/resources/message#allowed-mentions-object)

## Capture errors

```ts
import { createTracker, discordWebhook } from 'hamster-error-tracking';

const url = process.env.DISCORD_WEBHOOK_URL;
if (!url) throw new Error('Set DISCORD_WEBHOOK_URL');
const role = process.env.DISCORD_DEVELOPER_ROLE_ID;

const tracker = createTracker({
  service: 'checkout',
  environment: 'production',
  transports: [discordWebhook({ webhookUrl: url, roleIds: role ? [role] : [] })],
});

try {
  await processOrder();
} catch (error) {
  const { eventId, deliveries } = await tracker.captureError(error, {
    title: 'Checkout failed',
    description: 'Order creation failed. Check the checkout logs before retrying.',
    severity: 'critical',
    route: '/orders/[id]',
  });
  for (const delivery of deliveries) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', eventId, delivery.reason);
    }
  }
  throw error;
}
```

Set `title` and `description` per call to explain what failed and what the developer should check. When omitted or blank, Discord uses the error name and the available error message. If enabled, stack frames follow the description. See the [Developer Guide](skills/hamster-error-tracking/references/developer-guide.md) and [Codex skill](skills/hamster-error-tracking/SKILL.md) for integration patterns.

- **Next.js on Vercel** — copy [instrumentation.ts](examples/nextjs/instrumentation.ts) to the app root, or `src/` alongside `app/` or `pages/`. Next.js 15+ provides `onRequestError`. The example targets the Node.js runtime and awaits alert delivery before returning. React can process errors before this hook sees them. If a critical error's original name is unavailable there, capture it where it originates and avoid reporting the same failure again from the framework hook. [Next.js instrumentation](https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation)
- **Elysia on Bun** — use the hook in [app.ts](examples/elysia/app.ts) on the application before defining its routes. Its hook lets Elysia continue handling the original error. For a plugin, use Elysia's error-hook scope settings as needed. [Elysia error handling](https://elysiajs.com/patterns/error-handling)
- **Other frameworks and jobs** — initialize a single tracker and call `await tracker.captureError(error, context)` from your server error handler or job boundary. Pass an application route template, such as `/orders/[id]`, in place of a raw URL. Explicitly set `severity: 'critical'` for incidents that should wake developers.

## Delivery and data handling

- `captureError()` returns an event ID and one outcome per transport. A failed outcome may include an HTTP status code, never Discord response text or the webhook URL. Set up your application's logging for failed outcomes.
- The default delivery budget is **2 seconds per event**, including retries, and the default capacity is **8 in-flight transport calls per tracker instance**. Change these with `timeoutMs` and `maxInFlight`. Discord uses `wait=true` and can retry once for a `429` with usable retry guidance or an explicit transient `5xx` within budget. A retry after a `5xx` can produce a duplicate. Timeouts, network failures, permanent HTTP failures, and overload are reported to the application. Delivery is best effort and uses no persistent queue.
- The alert includes service, environment, severity, and an event ID. Optional context accepts only route, method, request ID, release, and framework. Pass values suitable for operational alerts. The tracker removes common credential and token patterns, but application error names, messages, and metadata can still contain sensitive data. Where message content is sensitive, set `includeMessage: false`. Stack frames are opt-in with `includeStack: true`.
- Discord pings are explicitly allowlisted and appear in message content only for `critical`. Mentions in error text never page users or roles.

## Add another notification channel

Supply a `Transport` with a `name` and an asynchronous `send(event, signal, deadline)` method. Read the normalized `ErrorEvent`, forward `signal` to any network call, respect the deadline on the `performance.now()` clock, and return `{ status: 'delivered' }` or a typed failure. Add the transport to `transports` when creating the tracker. The tracker runs enabled transports in parallel, applies the same event deadline, and returns each outcome independently.

## Develop

```sh
npm ci
bun run build
bun test --coverage
npm pack --dry-run
```

For a package smoke test, run `npm pack`, install the tarball in a separate consumer project with npm or Bun, and run `node /path/to/hamster-error-tracking/tests/package-smoke.mjs` from the consumer directory. Use `bun` in place of `node` to verify the Bun runtime. The script uses a simulated Discord response.
