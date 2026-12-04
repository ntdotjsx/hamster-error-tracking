import type { Instrumentation } from 'next';
import { createTracker, discordWebhook, type Tracker } from 'hamster-error-tracking';

let tracker: Tracker | undefined;

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.DISCORD_WEBHOOK_URL) return;

  try {
    tracker ??= createTracker({
      service: 'storefront',
      environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development',
      transports: [discordWebhook({
        webhookUrl: process.env.DISCORD_WEBHOOK_URL,
        roleIds: process.env.DISCORD_DEVELOPER_ROLE_ID ? [process.env.DISCORD_DEVELOPER_ROLE_ID] : [],
      })],
    });

    const result = await tracker.captureError(error, {
      title: 'Storefront request failed',
      description: 'Check the Vercel function logs for the route and deployment shown below.',
      severity: error instanceof Error && error.name === 'CriticalServiceError' ? 'critical' : 'error',
      route: context.routePath,
      method: request.method,
      framework: 'nextjs',
      release: process.env.VERCEL_GIT_COMMIT_SHA,
    });
    for (const delivery of result.deliveries) {
      if (delivery.status === 'failed') {
        console.warn('Error alert delivery failed', result.eventId, delivery.reason);
      }
    }
  } catch {
    console.warn('Error tracker is unavailable. Check the server configuration.');
  }
};
