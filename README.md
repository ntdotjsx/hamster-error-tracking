# Hamster Error Tracking

Server-side error alerts for Node.js and Bun. Send errors to a Discord webhook, optionally mention a developer role for critical incidents, and plug in another notification channel through the same tracker. The package has zero runtime dependencies.

## Install

```sh
npm install hamster-error-tracking
# or
bun add hamster-error-tracking
```

The package targets Node.js 22.12+ and Bun. For Next.js on Vercel, use the Node.js runtime. For a local build, run `npm ci`, `bun run build`, and `npm pack`, then install the resulting `.tgz` by path.

## Set up Discord and environment variables

1. Open **Edit Channel → Integrations → Webhooks** in the target Discord channel, create a webhook, and copy its URL.
2. Put the URL in the app's server-side environment. Replace the example URL with your own. Leave the Role ID commented out until you want critical alerts to ping a role.

```dotenv
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN
HAMSTER_SERVICE_NAME=checkout-api
# DISCORD_DEVELOPER_ROLE_ID=123456789012345678
```

| Variable | How Hamster uses it |
| --- | --- |
| `DISCORD_WEBHOOK_URL` | Required for the default Discord transport. Without it, `init()` leaves default delivery disabled. |
| `HAMSTER_SERVICE_NAME` | Optional name shown on alerts. Defaults to the app's npm package name or `app`. An explicit `service` passed to `init()` takes precedence. |
| `DISCORD_DEVELOPER_ROLE_ID` | Optional Discord Role ID. Only `critical` alerts ping this role. |
| `VERCEL_ENV` / `NODE_ENV` | Optional environment shown in alerts. Uses `VERCEL_ENV` first, then `NODE_ENV`, then `development`. Vercel and Next.js normally set these for you. |
| `VERCEL_GIT_COMMIT_SHA` | Optional default release shown in Diagnostics. Vercel can supply it. |
| `HAMSTER_INCLUDE_STACK` | Optional. Set to `true` to show stack frames in the default Discord tracker. |

- **Next.js locally** — put the variables in `.env.local` at the app root, add [instrumentation.ts](examples/nextjs/instrumentation.ts), and restart the app.
- **Next.js on Vercel** — open **Project → Settings → Environment Variables**. Set the variables for **Production** and, if needed, **Preview**. Redeploy after changing them. Use a test webhook for Preview.
- **Elysia on Bun** — put the variables in `.env` at the app root and call `init()` when starting the server. Bun loads the file when you run the app.
- **Node.js** — set the variables through your deployment environment, or run a local server with `node --env-file=.env server.mjs`.

Keep the URL in your server's secret settings and use a fresh webhook URL if it is exposed. For Next.js, keep these variables free of the `NEXT_PUBLIC_` prefix. [Next.js environment variables](https://nextjs.org/docs/app/guides/environment-variables) · [Vercel environment variables](https://vercel.com/docs/environment-variables) · [Bun environment variables](https://bun.com/docs/runtime/environment-variables) · [Node.js CLI](https://nodejs.org/api/cli.html#--env-fileconfig)

To enable developer pings, turn on Discord Developer Mode, use **Copy Role ID** on the test role, and set `DISCORD_DEVELOPER_ROLE_ID`. The role must be mentionable and members need access to the channel. Send a regular `error` and a `critical` event to verify only the second sends a role ping.

A regular Discord text channel works directly. For an existing thread, add `?thread_id=THREAD_ID` to the webhook URL. [Discord Webhook API](https://docs.discord.com/developers/resources/webhook#execute-webhook) · [Allowed Mentions](https://docs.discord.com/developers/resources/message#allowed-mentions-object)

## Capture errors

```ts
import * as Hamster from 'hamster-error-tracking';

Hamster.init({ service: 'checkout' }); // Once in the server startup code.

try {
  await processOrder();
} catch (error) {
  const result = await Hamster.captureException(error, {
    title: 'Checkout failed',
    description: 'Order creation failed. Check the checkout logs before retrying.',
    severity: 'critical',
    statusCode: 503,
    route: '/orders/[id]',
  });
  for (const delivery of result?.deliveries ?? []) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', result?.eventId, delivery.reason);
    }
  }
  throw error;
}
```

With only `DISCORD_WEBHOOK_URL` configured, `Hamster.init()` is enough. It reads `DISCORD_DEVELOPER_ROLE_ID` for critical alerts, `HAMSTER_SERVICE_NAME` for the service name, and `VERCEL_ENV` or `NODE_ENV` for the environment. Pass `enabled: false` to disable the default tracker. Without a configured transport, captures resolve to `undefined`. The standalone `captureError` export is an alias for `captureException`.

Set `title` and `description` per call to explain what failed and what the developer should check. When omitted or blank, Discord uses the error name and the available error message. If enabled, stack frames follow the description. See the [Developer Guide](skills/hamster-error-tracking/references/developer-guide.md) and [Codex skill](skills/hamster-error-tracking/SKILL.md) for integration patterns.

### Discord reaction GIFs

Alerts show a status label and reaction GIF by default. Pass an HTTP `statusCode` when known. If omitted, the tracker checks for a numeric `statusCode` or `status` on the thrown error. It accepts integer HTTP error codes from 400 to 599.

| Alert | Discord label | Reaction |
| --- | --- | --- |
| Unknown HTTP status | Error · Needs investigation | [Cat with tongue out](https://tenor.com/view/cat-with-tongue-eat-it-up-hungry-thirsty-feed-gif-15619190926149517407) |
| `4xx` | Client error · HTTP code | [Side-eye cat](https://tenor.com/view/cat-filter-side-eye-oop-embarrassed-gif-15410565035060767590) |
| `5xx` | Server error · HTTP code | [Ralph Wiggum “I’m in danger”](https://tenor.com/view/ralph-wiggum-the-simpsons-simpsons-i%27m-in-danger-im-in-danger-gif-12212469452113785130) |
| `critical` | Critical incident, with the HTTP code when known | Ralph Wiggum “I’m in danger” |

Set `init({ includeGif: false })` or `discordWebhook({ webhookUrl, includeGif: false })` for text-only alerts. Role notifications still require `severity: 'critical'` and a configured role.

One Discord embed contains the status, Developer summary, Error details, Context, and a **Diagnostics** code block. The GIF is in the top-right thumbnail. The **Error** section shows the exception type, message, error code or Next.js digest, and available cause. Set `includeMessage: false` if you want to omit exception messages and cause text.

Copy the Event ID and any available Request ID, route, and release from **Diagnostics**. The Next.js hook can use `x-vercel-id` or `x-request-id` when it contains a valid identifier. Set `HAMSTER_INCLUDE_STACK=true` or `init({ includeStack: true })` to get a separate **Stack trace** block. [Discord code blocks](https://support.discord.com/hc/en-us/articles/210298617-Markdown-Text-101-Chat-Formatting-Bold-Italic-Underline)

- **Next.js on Vercel** — copy [instrumentation.ts](examples/nextjs/instrumentation.ts) to the app root, or `src/` alongside `app/` or `pages/`. It connects Next.js 15+ server errors directly to `captureRequestError` and awaits each alert. For custom title, description, or severity, call `captureRequestError(error, request, context, details)` inside your own hook. [Next.js instrumentation](https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation)
- **Elysia on Bun** — use the hook in [app.ts](examples/elysia/app.ts) on the application before defining its routes. Its hook lets Elysia continue handling the original error. For a plugin, use Elysia's error-hook scope settings as needed. [Elysia error handling](https://elysiajs.com/patterns/error-handling)
- **Other frameworks and jobs** — call `init()` at server startup and `await captureException(error, context)` from your error handler or job boundary. Pass a route template such as `/orders/[id]` and explicitly set `severity: 'critical'` for incidents that should wake developers.

## Delivery and data handling

- `captureError()` returns an event ID and one outcome per transport. A failed outcome may include an HTTP status code, never Discord response text or the webhook URL. Set up your application's logging for failed outcomes.
- The default delivery budget is **2 seconds per event**, including retries, and the default capacity is **8 in-flight transport calls per tracker instance**. Change these with `timeoutMs` and `maxInFlight`. Discord uses `wait=true` and can retry once for a `429` with usable retry guidance or an explicit transient `5xx` within budget. A retry after a `5xx` can produce a duplicate. Timeouts, network failures, permanent HTTP failures, and overload are reported to the application. Delivery is best effort and uses no persistent queue.
- The alert includes service, environment, severity, and an event ID. Optional context accepts only route, method, request ID, release, and framework. Pass values suitable for operational alerts. The tracker removes common credential and token patterns, but application error names, messages, and metadata can still contain sensitive data. Where message content is sensitive, set `includeMessage: false`. Stack frames are opt-in with `includeStack: true`.
- Discord pings are explicitly allowlisted and appear in message content only for `critical`. Mentions in error text never page users or roles.

## Add another notification channel

Supply a `Transport` with a `name` and an asynchronous `send(event, signal, deadline)` method. Read the normalized `ErrorEvent`, forward `signal` to any network call, respect the deadline on the `performance.now()` clock, and return `{ status: 'delivered' }` or a typed failure. An explicit `transports` array in `init()` replaces the environment-based Discord default. To send to both Discord and another channel, include `discordWebhook(...)` and the other transport in the array. Use `createTracker()` when you need independent trackers in the same process.

## Develop

```sh
npm ci
bun run build
bun test --coverage
npm pack --dry-run
```

For a package smoke test, run `npm pack`, install the tarball in a separate consumer project with npm or Bun, and run `node /path/to/hamster-error-tracking/tests/package-smoke.mjs` from the consumer directory. Use `bun` in place of `node` to verify the Bun runtime. The script uses a simulated Discord response.
