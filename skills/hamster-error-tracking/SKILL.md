---
name: hamster-error-tracking
description: Integrate hamster-error-tracking into Next.js, Elysia, or other server frameworks. Use when adding Discord error alerts, developer-defined titles and descriptions, or critical role notifications.
---

# Hamster Error Tracking

1. Call `init()` once at server startup. Connect Next.js `onRequestError` to `captureRequestError`, or call `captureException` from Elysia `onError` or a local `catch`. Use `createTracker()` for independent tracker instances. Read the [Developer Guide](references/developer-guide.md) for setup and examples.
2. Await `captureException(error, { title, description, severity, statusCode })` and preserve the app's existing error response or rethrow. Use one capture path per failure. Pass the HTTP status when known to render its label and GIF in Discord. Use `includeGif: false` in the Discord setup when the project wants text-only alerts.
3. Use server-only `DISCORD_WEBHOOK_URL` and optional `DISCORD_DEVELOPER_ROLE_ID`. Default to `error` and select `critical` only for incidents that should page the configured role. Keep customer information, secrets, and raw request data out of custom text.
4. Verify with a successful mocked webhook response and a delivery failure. Check that the custom title and description reach the embed, the original error behavior is preserved, and role mentions are limited to critical events. For a live check, use an authorized test webhook.
