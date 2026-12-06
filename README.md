# Hamster Error Tracking

Server-side error alerts for Node.js and Bun. Send errors to a Discord webhook, optionally mention a developer role for critical incidents, and plug in additional notification channels through the same tracker. Zero runtime dependencies.

[![NPM Downloads](https://nodei.co/npm-dl/hamster-error-tracking.png)](https://npm-stat.com/charts.html?package=hamster-error-tracking)

![NPM Version](https://img.shields.io/npm/v/hamster-error-tracking?style=flat-square)
![Weekly Downloads](https://img.shields.io/npm/dw/hamster-error-tracking?style=flat-square)
![Monthly Downloads](https://img.shields.io/npm/dm/hamster-error-tracking?style=flat-square)

## Download Statistics

<a href="https://www.npmjs.com/package/hamster-error-tracking">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/npm-stats-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/npm-stats-light.svg" />
    <img alt="hamster-error-tracking npm download analytics" src="./assets/npm-stats-dark.svg" width="800" />
  </picture>
</a>

## Install

```sh
npm install hamster-error-tracking
# or
bun add hamster-error-tracking
# or
pnpm add hamster-error-tracking
```

Targets **Node.js 22.12+** and **Bun**. For Next.js on Vercel, use the Node.js runtime (`process.env.NEXT_RUNTIME === 'nodejs'`).

## Set up Discord and environment variables

1. In Discord, open **Edit Channel → Integrations → Webhooks**, create a webhook, and copy its URL.
2. Add the environment variables to your server environment (see [.env.example](.env.example)). Keep `DISCORD_DEVELOPER_ROLE_ID` commented out until you want `critical` alerts to ping a role.

```dotenv
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/WEBHOOK_ID/WEBHOOK_TOKEN
HAMSTER_SERVICE_NAME=checkout-api
# DISCORD_DEVELOPER_ROLE_ID=123456789012345678
# HAMSTER_INCLUDE_STACK=true
# NODE_ENV=production
# VERCEL_ENV=production
# VERCEL_GIT_COMMIT_SHA=
```

### Environment variable reference

| Variable | Required | Default / Fallback Order | Purpose |
| --- | --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | Yes (default transport) | `init({ webhookUrl })` → `DISCORD_WEBHOOK_URL` | Discord Incoming Webhook URL (`https://discord.com/api/webhooks/...`). Without it (and without custom `transports`), `init()` leaves tracking disabled. |
| `DISCORD_NOISE_WEBHOOK_URL` | No | `init({ noiseWebhookUrl })` → `DISCORD_NOISE_WEBHOOK_URL` | Optional separate Discord webhook URL (or thread) for events classified as browser noise. |
| `HAMSTER_SERVICE_NAME` | No | `init({ service })` → `HAMSTER_SERVICE_NAME` → `npm_package_name` → `'app'` | Service name shown in Discord Context. |
| `DISCORD_DEVELOPER_ROLE_ID` | No | `init({ roleIds })` → `[DISCORD_DEVELOPER_ROLE_ID]` → `[]` | Discord Role ID (17–20 digit snowflake). Only `severity: 'critical'` alerts ping this role. |
| `HAMSTER_INCLUDE_STACK` | No | `init({ includeStack })` → `HAMSTER_INCLUDE_STACK === 'true'` → `false` | Set to `true` to include bounded stack frames in alerts. |
| `VERCEL_ENV` / `NODE_ENV` | No | `init({ environment })` → `VERCEL_ENV` → `NODE_ENV` → `'development'` | Environment label shown in Discord Context. |
| `VERCEL_GIT_COMMIT_SHA` | No | `captureException({ release })` → `init({ release })` → `VERCEL_GIT_COMMIT_SHA` | Release / commit SHA shown in Diagnostics. |

### Where to place `.env` per runtime

- **Next.js locally** — put variables in `.env.local` at the project root, add [instrumentation.ts](examples/nextjs/instrumentation.ts), and restart the dev server.
- **Next.js on Vercel** — open **Project → Settings → Environment Variables**, configure for **Production** (and a separate test webhook for **Preview**), then redeploy.
- **Elysia on Bun** — put variables in `.env` at the project root and call `init()` at server startup. Bun loads `.env` automatically.
- **Node.js** — inject variables via your deployment platform, or locally with `node --env-file=.env server.mjs`.

> **Security:** Never expose these variables to the browser and never prefix them with `NEXT_PUBLIC_`. Rotate the webhook URL immediately if it is ever leaked.

### Discord role mentions and threads

- **Role mentions:** Enable Discord Developer Mode, right-click the role → **Copy Role ID**, and set `DISCORD_DEVELOPER_ROLE_ID` (or pass `roleIds: ['...']` to `init()` — up to 10 role IDs). The role must be mentionable and members need access to the channel.
- **Discord threads:** Append `?thread_id=THREAD_ID` to `DISCORD_WEBHOOK_URL` to post into an existing thread.

References: [Next.js env vars](https://nextjs.org/docs/app/guides/environment-variables) · [Vercel env vars](https://vercel.com/docs/environment-variables) · [Bun env vars](https://bun.com/docs/runtime/environment-variables) · [Node.js `--env-file`](https://nodejs.org/api/cli.html#--env-fileconfig) · [Discord Webhook API](https://docs.discord.com/developers/resources/webhook#execute-webhook)

## Quick start

```ts
import * as Hamster from 'hamster-error-tracking';

// Call once during server startup.
// With DISCORD_WEBHOOK_URL set, Hamster.init() works with no arguments.
Hamster.init({ service: 'checkout' });

try {
  await processOrder();
} catch (error) {
  const result = await Hamster.captureException(error, {
    title: 'Checkout failed',
    description: 'Order creation failed. Check the checkout logs before retrying.',
    severity: 'critical',
    statusCode: 503,
    route: '/orders/[id]',
    method: 'POST',
  });

  for (const delivery of result?.deliveries ?? []) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', result?.eventId, delivery.reason);
    }
  }

  throw error;
}
```

`captureError` is exported as an alias for `captureException`. Without a configured transport (or when `init({ enabled: false })` is called), captures resolve to `undefined`.

## Framework integrations

### Next.js (App Router / Pages Router on Node.js runtime)

Copy [examples/nextjs/instrumentation.ts](examples/nextjs/instrumentation.ts) to your project root (or `src/` alongside `app/` or `pages/`):

```ts
import type { Instrumentation } from 'next';
import { captureRequestError, init } from 'hamster-error-tracking';

export function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') init();
}

export const onRequestError: Instrumentation.onRequestError = captureRequestError;
```

For custom titles, descriptions, or severity per route, wrap `captureRequestError` in your own hook and pass `details` as the 4th argument:

```ts
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  await captureRequestError(error, request, context, {
    title: 'Unhandled Next.js request error',
    severity: context.routePath.startsWith('/api/payments') ? 'critical' : 'error',
  });
};
```

`captureRequestError` automatically extracts `x-vercel-id` or `x-request-id` when valid.

### Elysia on Bun

Register `.onError(...)` before defining routes (see [examples/elysia/app.ts](examples/elysia/app.ts)):

```ts
import { Elysia } from 'elysia';
import { captureException, init } from 'hamster-error-tracking';

init();

export const app = new Elysia()
  .onError(async ({ error, code, request, route, set }) => {
    if (code === 'NOT_FOUND' || code === 'VALIDATION' || code === 'PARSE') return;
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : set.status;
    if (typeof status === 'number' && status >= 400 && status < 500) return;

    await captureException(error, {
      title: 'API request failed',
      description: 'Check the API logs for the route shown below.',
      severity: error instanceof Error && error.name === 'CriticalServiceError' ? 'critical' : 'error',
      statusCode: typeof status === 'number' ? status : undefined,
      method: request.method,
      route,
      framework: 'elysia',
    });
  });
```

### Other frameworks and background jobs

Call `init()` once at server or worker startup and `await captureException(error, context)` inside your error handler or job `catch` block. Pass a route template such as `/orders/[id]` and set `severity: 'critical'` only for incidents that should wake developers.

## API reference

### `init(options?: InitOptions)`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `webhookUrl` | `string` | `DISCORD_WEBHOOK_URL` | Discord webhook URL for the default transport. |
| `noiseWebhookUrl` | `string` | `DISCORD_NOISE_WEBHOOK_URL` | Optional dedicated Discord webhook URL for browser noise alerts. |
| `noise` | `NoiseOptions \| false` | `{ mode: 'label', rules: defaultNoiseRules }` | Browser noise classification config (`mode: 'label' \| 'drop'`, `rules`, `firstPartyHosts`, `onNoise`). Set `false` to disable. |
| `roleIds` | `readonly string[]` | `[DISCORD_DEVELOPER_ROLE_ID]` | Up to 10 Discord Role IDs to ping on `critical` alerts. |
| `includeGif` | `boolean` | `true` | Include status reaction GIF thumbnail in Discord embeds. |
| `service` | `string` | `HAMSTER_SERVICE_NAME \|\| npm_package_name \|\| 'app'` | Service name shown in alerts (max 100 chars). |
| `environment` | `string` | `VERCEL_ENV \|\| NODE_ENV \|\| 'development'` | Environment label shown in alerts (max 64 chars). |
| `release` | `string` | `VERCEL_GIT_COMMIT_SHA` | Default release / commit SHA in Diagnostics (max 120 chars). |
| `timeoutMs` | `number` | `2000` | Per-event delivery budget in ms including retries (`1`–`30000`). |
| `maxInFlight` | `number` | `8` | Max concurrent in-flight transport calls per tracker (`1`–`128`). |
| `includeMessage` | `boolean` | `true` | Include exception message and cause text. Set `false` for sensitive errors. |
| `includeStack` | `boolean` | `HAMSTER_INCLUDE_STACK === 'true'` | Opt in to bounded stack frames (`Stack trace` block). |
| `transports` | `readonly Transport[]` | Default Discord transport | Explicit transport list; replaces the env-based Discord default. |
| `enabled` | `boolean` | `true` | Set `false` to disable the default tracker cleanly. |

### `captureException(error, context?)` / `captureError(error, context?)`

| Context Field | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | Error `name` | Custom Discord embed title (max 256 chars). |
| `description` | `string` | — | Custom developer summary / runbook hint (max 2400 chars). |
| `severity` | `'error' \| 'critical'` | `'error'` | Use `'critical'` to ping configured Discord role(s). |
| `statusCode` | `number` | `error.statusCode ?? error.status` | Integer HTTP error code `400`–`599` used for status label and GIF. |
| `route` | `string` | — | Route template (e.g. `/orders/[id]`, query/hash stripped, max 200 chars). |
| `method` | `string` | — | HTTP method (e.g. `POST`, max 24 chars). |
| `requestId` | `string` | — | Request correlation ID (max 120 chars). |
| `release` | `string` | `init({ release })` | Release override for this event (max 120 chars). |
| `framework` | `string` | — | Framework label (e.g. `nextjs`, `elysia`, max 48 chars). |

Returns `Promise<CaptureResult | undefined>`:

```ts
type CaptureResult = {
  eventId: string;
  classification: 'actionable' | 'noise';
  noise?: { rule: string; confidence: 'high' | 'low'; reason: string };
  dropped?: boolean;
  deliveries: Array<
    | { transport: string; status: 'delivered' }
    | {
        transport: string;
        status: 'failed';
        reason: 'timeout' | 'capacity' | 'rate_limit' | 'http' | 'network' | 'transport';
        statusCode?: number;
      }
  >;
};
```

### Custom transports and `createTracker()`

Use `createTracker()` for independent tracker instances, or pass custom `Transport` implementations to `init({ transports: [...] })`. Including `transports` replaces the env-based Discord default — include `discordWebhook(...)` in the array to keep Discord alongside another channel:

```ts
import { createTracker, discordWebhook, init, type Transport } from 'hamster-error-tracking';

const slackTransport: Transport = {
  name: 'slack',
  async send(event, signal, deadline) {
    if (performance.now() >= deadline) return { status: 'failed', reason: 'timeout' };
    const res = await fetch(process.env.SLACK_WEBHOOK_URL!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `[${event.service}] ${event.title ?? event.name}` }),
      signal,
    });
    return res.ok
      ? { status: 'delivered' }
      : { status: 'failed', reason: 'http', statusCode: res.status };
  },
};

init({
  service: 'checkout',
  transports: [
    discordWebhook({ webhookUrl: process.env.DISCORD_WEBHOOK_URL!, includeGif: true }),
    slackTransport,
  ],
});

// Or create a standalone tracker instance:
const billingTracker = createTracker({
  service: 'billing',
  environment: process.env.NODE_ENV ?? 'development',
  transports: [slackTransport],
});
```

## Discord alert layout and reaction GIFs

Alerts render in a single Discord embed with the status header, Developer summary, **Error** details (type, code/Next.js digest, message, cause), **Context**, a copyable **Diagnostics** code block (Event ID, Request ID, Route, Release), an optional **Stack trace** block, and a reaction GIF thumbnail in the top-right corner.

| Alert | Discord label | Reaction |
| --- | --- | --- |
| Unknown HTTP status | `🔎 Error · Needs investigation` | [Cat with tongue out](https://tenor.com/view/cat-with-tongue-eat-it-up-hungry-thirsty-feed-gif-15619190926149517407) |
| `4xx` | `😬 Client error · HTTP 4xx` | [Side-eye cat](https://tenor.com/view/cat-filter-side-eye-oop-embarrassed-gif-15410565035060767590) |
| `5xx` | `⚠️ Server error · HTTP 5xx` | [Ralph Wiggum "I'm in danger"](https://tenor.com/view/ralph-wiggum-the-simpsons-simpsons-i%27m-in-danger-im-in-danger-gif-12212469452113785130) |
| `critical` | `🚨 Critical incident` (+ HTTP code when known) | Ralph Wiggum "I'm in danger" |
| Browser noise | `🔇 Browser noise · Likely non-actionable` | None (omitted; never pings roles) |

Set `init({ includeGif: false })` or `discordWebhook({ webhookUrl, includeGif: false })` for text-only alerts.

## Browser noise classification

By default, Hamster classifies common browser-injected noise (such as `wallet-injection` errors on `window.ethereum` / `window.solana` and `extension-script` frames from `chrome-extension://`, `moz-extension://`, or `safari-web-extension://`) in `'label'` mode without dropping events. Raw stacks (both V8 and Safari/WebKit formats) are inspected for first-party frames even when `includeStack` is `false`. Events without a stack trace are marked `confidence: 'low'` and are never dropped even in `'drop'` mode.

```ts
import * as Hamster from 'hamster-error-tracking';

Hamster.init({
  service: 'jeju-pos',
  noiseWebhookUrl: process.env.DISCORD_NOISE_WEBHOOK_URL,
  noise: {
    mode: 'label', // 'label' | 'drop'
    firstPartyHosts: ['pos.example.com'],
    rules: Hamster.defaultNoiseRules,
    onNoise: (event) => {
      // Optional hook for external counters, metrics, or escalation
    },
  },
});
```

## Delivery and data handling

- **Non-throwing outcomes:** `captureException()` returns an `eventId` and per-transport outcomes. Failed outcomes may include an HTTP status code, never Discord response text or webhook URLs.
- **Bounded retries & timeouts:** Default budget is **2 seconds** (`timeoutMs`) and **8 in-flight calls** (`maxInFlight`). Discord uses `wait=true` and retries once on `429` (when valid retry guidance fits within budget) or transient `500`/`502`/`503`/`504` within budget. Delivery is best-effort with no persistent queue.
- **Redaction & safety:** Common webhook URLs, DB credentials, bearer/basic auth headers, JWTs, API tokens, query strings, and `password`/`secret`/`token`/`api_key`/`cookie` pairs are redacted automatically. For highly sensitive errors, set `includeMessage: false`.
- **Safe mentions:** Role pings are strictly allowlisted via `allowed_mentions` and sent only for `critical` events. Mentions inside error text never ping users or roles.

See also the [Developer Guide (Thai)](skills/hamster-error-tracking/references/developer-guide.md) and [Agent Skill](skills/hamster-error-tracking/SKILL.md).

## Develop

```sh
npm ci
bun run build
bun test --coverage
npm pack --dry-run
```

For a package smoke test, run `npm pack`, install the tarball in a separate consumer project with npm or Bun, and run `node /path/to/hamster-error-tracking/tests/package-smoke.mjs` (or `bun`) from the consumer directory.
