import { Elysia } from 'elysia';
import { createTracker, discordWebhook } from 'hamster-error-tracking';

const webhookUrl = Bun.env.DISCORD_WEBHOOK_URL;
const roleId = Bun.env.DISCORD_DEVELOPER_ROLE_ID;
const tracker = webhookUrl ? createTracker({
  service: 'api',
  environment: Bun.env.NODE_ENV ?? 'development',
  transports: [discordWebhook({ webhookUrl, roleIds: roleId ? [roleId] : [] })],
}) : undefined;

export const app = new Elysia()
  .onError(async ({ error, code, request, route, set }) => {
    if (!tracker || code === 'NOT_FOUND' || code === 'VALIDATION' || code === 'PARSE') return;
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : set.status;
    if (typeof status === 'number' && status >= 400 && status < 500) return;

    const result = await tracker.captureError(error, {
      title: 'API request failed',
      description: 'Check the API logs for the route shown below.',
      severity: error instanceof Error && error.name === 'CriticalServiceError' ? 'critical' : 'error',
      method: request.method,
      route,
      framework: 'elysia',
    });
    for (const delivery of result.deliveries) {
      if (delivery.status === 'failed') {
        console.warn('Error alert delivery failed', result.eventId, delivery.reason);
      }
    }
  });
