import { Elysia } from 'elysia';
import { captureException, init } from 'hamster-error-tracking';

init();

export const app = new Elysia()
  .onError(async ({ error, code, request, route, set }) => {
    if (code === 'NOT_FOUND' || code === 'VALIDATION' || code === 'PARSE') return;
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : set.status;
    if (typeof status === 'number' && status >= 400 && status < 500) return;

    const result = await captureException(error, {
      title: 'API request failed',
      description: 'Check the API logs for the route shown below.',
      severity: error instanceof Error && error.name === 'CriticalServiceError' ? 'critical' : 'error',
      statusCode: typeof status === 'number' ? status : undefined,
      method: request.method,
      route,
      framework: 'elysia',
    });
    if (!result) return;
    for (const delivery of result.deliveries) {
      if (delivery.status === 'failed') {
        console.warn('Error alert delivery failed', result.eventId, delivery.reason);
      }
    }
  });
