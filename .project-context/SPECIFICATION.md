# HAMSTER-ERROR-TRACKING v0.5.0

- Baseline: 2026-12-04, Asia/Bangkok
- Status: Blueprint approved and implemented. v0.3.0 is publicly available on npm and tagged latest.
- First production target: Next.js on Vercel or another Node.js serverless host
- Scope: Server-side errors with Discord Webhook alerts and developer-role mentions for critical events
- Distribution: Public npm registry, one package installable with npm and Bun
- Delivery: Bounded best effort, with failure status returned to the caller
- Target: Deliver the first release within five hours

## Compatibility and official references

- First fixture: [Next.js 16.5.0](https://github.com/vercel/next.js/releases/tag/v16.5.0) App Router, exercising [onRequestError](https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation) in production mode with the Node.js runtime. Use the 26.x default documented by [Vercel](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) and smoke-test 26.13.0 locally. Check Node.js 24 LTS as a second target.
- Second fixture: [Elysia 1.4.32](https://github.com/elysiajs/elysia/releases/tag/1.4.32) on [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5), exercising [onError](https://elysiajs.com/patterns/error-handling). Local integration verification used Bun 1.4.4.
- Build with [Bun](https://bun.com/docs/bundler) and publish JS plus TypeScript declarations. Zero runtime dependencies. Use explicit versions for framework test fixtures. Use the [npm public registry](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/) with the approved name hamster-error-tracking. The name returned HTTP 404 on 2026-12-04 and must be checked again at publish time. License: MIT.
- MCP discovery is recorded in mcp_servers.json. These tools support docs, development diagnostics, and hosting checks. The package sends webhook requests directly to Discord.

## API and integration

- createTracker({ service, environment, transports }) returns captureError(error, context?). The input accepts unknown thrown values. Context accepts optional developer-defined title and description, severity error or critical, an allowlisted route template, HTTP method, request ID, release, and framework fields as applicable.
- captureError resolves to an event ID and per-transport statuses (delivered or failed with a safe reason). Each transport accepts a sanitized event and an abort signal. Delivery failures keep the original app error behavior intact.
- Discord Webhook URL is provided as a server-only secret. Optional role IDs are deployment configuration. Only a critical event may populate Discord content with the configured role mention and explicit allowed-mentions role IDs. Use an embed for the incident details.
- Automatic server capture defaults to severity error. Critical escalation is available through explicit capture or an app-defined classifier. Next.js awaits delivery in onRequestError and forwards a route template and method rather than the raw request. Elysia uses onError and preserves the existing response behavior, with routine client errors filtered by the example. Other frameworks use manual capture.
- Include event ID, timestamp, app and environment, severity, safe error name and summary, and optional bounded sanitized stack. Omit request headers, cookies, bodies, and query strings. Redact known token, credential, and webhook patterns. Document configurable message and stack controls for applications with sensitive error text.
- Discord delivery uses wait=true and a default two-second total budget. Permit at most one retry on HTTP 429 when the Discord-provided delay fits the remaining budget, or on explicit transient 5xx within budget. Timeout, ambiguous network failure, permanent 4xx, and missing retry guidance return failure. A 5xx retry can duplicate an alert. Bound concurrent sends per process and report capacity failures. A restart or scale-out has no shared queue or persisted state.

## Implementation and verification

1. package.json, build config and script, and LICENSE define version, published files, exports, and typings.
2. src/index.ts and src/tracker.ts define the typed tracker contract and delivery results. src/discord.ts handles payloads and transport. Keep all entry points server-side.
3. README.md and examples/ provide setup for Next.js/Vercel, Elysia/Bun and other frameworks, plus role configuration and a test-channel smoke check.
4. Tests cover role allowlisting, redaction, limits, deadlines, 429 and failure handling. Install the packed tarball in clean npm and Bun fixtures and verify framework behavior. Inspect the tarball before public publish.
5. Publish v0.3.0 and verify npm and Bun installs from the registry if registry credentials and permissions are available. A live role notification is verified only with authorization and a designated Discord test webhook. Do not record webhook URLs or npm credentials in project files.

## References

- Discord API: https://docs.discord.com/developers/resources/webhook#execute-webhook
- Discord mentions: https://docs.discord.com/developers/resources/message#allowed-mentions-object
- Discord rate limits: https://docs.discord.com/developers/topics/rate-limits
- npm publishing authentication: https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/

## Verification record

- 13 automated tests passed, including redaction, role alert policy, rate limits, timeouts, and capacity.
- The final v0.1.0 tarball installed in clean npm and Bun projects. Next.js 16.5.0 production-mode route tests passed on Node.js 26.13.0 and 24.22.3. Elysia 1.4.32 smoke tests passed on Bun 1.4.4. Both integrations exercised regular and critical alerts through a simulated Discord endpoint.
- The release and fresh installs were verified for v0.3.0. Live Discord delivery was confirmed for an ordinary error. The developer-role notification remains to be verified after a test role ID is provided.

### v0.2.0

- Added optional title and description to captureError context and the shared ErrorEvent. Discord uses them for its embed, falls back to error details when fields are omitted or blank, and preserves optional stack frames. Both strings pass through redaction and length limits.
- Published-artifact contents include a Codex skill and Thai Developer Guide under skills/hamster-error-tracking/. Public npm release received HTTP 403 with the supplied credentials.
- Discord live delivery from the installed tarball returned the expected custom embed. Event ID 073b2a5a-4eeb-4436-a84b-14c53c7321ce.

- Expanded the automated suite to 55 cases, with 100% line coverage reported by Bun. The final tarball passed the reproducible package-consumer smoke test on Node.js 26, Node.js 24, and Bun.

### v0.3.0

- The default SDK initializes from server environment variables with init(). Capture errors from application code with captureException() or the captureError alias. Explicit transports override the default Discord transport. Independent integrations can still use createTracker().
- Next.js can assign captureRequestError directly to onRequestError. The SDK shares initialization across server bundles in the same runtime. Alert details remain overridable per capture.
- The packaged Developer Guide and Codex skill document the new setup.

- Published at https://www.npmjs.com/package/hamster-error-tracking/v/0.3.0. Verified npm and Bun installations and registry SHA-1 f6ff6e8eced9c3c8b1c4099d61c76ab9c09be58d.

### v0.4.0

- Discord alerts show a status label and reaction GIF by default. Use the user-supplied Tenor GIFs for unknown HTTP status, client errors, server errors, or critical incidents. Critical severity takes precedence, and the numeric HTTP status remains visible. Configure includeGif: false to keep the status label without an image.
- The tracker accepts an explicit numeric statusCode in 400–599, with fallback to the numeric statusCode or status on the error. HTTP status does not change mention behavior.
- The local tarball passed 77 automated tests, npm and Bun consumer smoke tests, and four live Discord checks that confirmed the proxied image. The npm latest tag remains v0.3.0.

### v0.5.0

- A native Discord heading shows the status above a single copyable Diagnostics block. The block contains the Event ID and any available Request ID, route, and release. Context is displayed without inline columns, and alerts use the high-resolution GIF variants.
- README documents server-only configuration for Next.js, Vercel, Bun/Elysia and Node.js. Framework examples use init() so the README environment values apply directly.
- Verified with 79 automated cases, clean package consumption and framework smoke tests, and seven actual Discord webhook messages. Discord returned the expected heading, fenced diagnostics, context, and embed media details.
