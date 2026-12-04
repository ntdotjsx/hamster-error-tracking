import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { captureError, captureException, captureRequestError, init, type ErrorEvent, type Transport } from '../src/index.js';

const envKeys = ['DISCORD_WEBHOOK_URL', 'DISCORD_DEVELOPER_ROLE_ID', 'HAMSTER_SERVICE_NAME',
  'npm_package_name', 'VERCEL_ENV', 'NODE_ENV', 'VERCEL_GIT_COMMIT_SHA', 'HAMSTER_INCLUDE_STACK'] as const;
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
const webhookUrl = 'https://discord.com/api/webhooks/123456789012345679/mock-token';

beforeEach(() => {
  init({ enabled: false });
  for (const key of envKeys) delete process.env[key];
});

afterEach(() => {
  init({ enabled: false });
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function collector() {
  const events: ErrorEvent[] = [];
  const transport: Transport = {
    name: 'collector',
    async send(event) {
      events.push(event);
      return { status: 'delivered' };
    },
  };
  return { events, transport };
}

describe('default server SDK', () => {
  test('captures only after initialization and disables cleanly without a webhook', async () => {
    expect(await captureException(new Error())).toBeUndefined();
    const { transport, events } = collector();
    init({ transports: [transport] });
    init();
    expect(await captureError(new Error())).toBeUndefined();
    expect(events).toHaveLength(0);
  });

  test('one env-only initialization sends an alert using the configured role, release and name', async () => {
    process.env.DISCORD_WEBHOOK_URL = webhookUrl;
    process.env.DISCORD_DEVELOPER_ROLE_ID = '123456789012345678';
    process.env.HAMSTER_SERVICE_NAME = 'checkout';
    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_GIT_COMMIT_SHA = 'fixture-sha';
    const deliver = mock(async (input: string | URL | Request, request?: RequestInit) => {
      expect(String(input)).toBe(webhookUrl + '?wait=true');
      const payload = JSON.parse(String(request?.body));
      expect(payload.content).toBe('<@&123456789012345678>');
      expect(payload.embeds[0]).toMatchObject({ title: 'Checkout failed' });
      expect(payload.embeds[0].description).toEndWith('\n\nCheck gateway');
      expect(payload.embeds[0].fields[2].value).toContain('Release: fixture-sha');
      expect(payload.embeds[0].fields[1].value).toContain('**Service** checkout\n**Environment** preview');
      return new Response(null, { status: 204 });
    });
    globalThis.fetch = Object.assign(deliver, { preconnect: originalFetch.preconnect });

    init({ includeGif: false });
    expect(deliver).not.toHaveBeenCalled();
    const result = await captureException(new Error('failed'), {
      title: 'Checkout failed', description: 'Check gateway', severity: 'critical',
    });
    expect(result?.deliveries).toEqual([{ transport: 'discord', status: 'delivered' }]);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  test('explicit webhook, empty roles and disabling GIFs override defaults', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'invalid environment URL';
    process.env.DISCORD_DEVELOPER_ROLE_ID = '123456789012345678';
    globalThis.fetch = Object.assign(async (_: string | URL | Request, request?: RequestInit) => {
      const payload = JSON.parse(String(request?.body));
      expect(payload.content).toBeUndefined();
      expect(payload.allowed_mentions).toEqual({ parse: [], roles: [] });
      expect(payload.embeds[0].thumbnail).toBeUndefined();
      return new Response(null, { status: 204 });
    }, { preconnect: originalFetch.preconnect });
    init({ webhookUrl, roleIds: [], service: 'api', environment: 'test', includeGif: false });
    expect((await captureError('error', { severity: 'critical' }))?.deliveries[0].status).toBe('delivered');
  });

  test('explicit transport ignores the environment webhook and honors event release overrides', async () => {
    process.env.DISCORD_WEBHOOK_URL = 'invalid environment URL';
    process.env.npm_package_name = 'worker';
    process.env.NODE_ENV = 'production';
    const { transport, events } = collector();
    init({ transports: [transport], release: 'default', includeMessage: false });
    const result = await captureError(new Error('private'), { title: 'Alert', release: 'override' });
    expect(captureError).toBe(captureException);
    expect(events[0]).toMatchObject({
      id: result?.eventId, service: 'worker', environment: 'production', title: 'Alert',
      release: 'override', message: undefined,
    });
    init({ enabled: false });
    expect(await captureException('ignored')).toBeUndefined();
  });

  test('reinitializes to a new tracker and supports disabling with an empty transport array', async () => {
    const first = collector();
    const second = collector();
    init({ transports: [first.transport] });
    await captureException('one');
    init({ transports: [second.transport] });
    await captureException('two');
    init({ transports: [] });
    await captureException('ignored');
    expect(first.events.map((event) => event.message)).toEqual(['one']);
    expect(second.events.map((event) => event.message)).toEqual(['two']);
  });
});

describe('Next.js request hook', () => {
  test('captures safe route metadata and accepts alert overrides', async () => {
    const { transport, events } = collector();
    init({ transports: [transport] });
    const request = { method: 'GET', path: '/orders/99?secret=raw', headers: {
      cookie: 'private', 'x-vercel-id': 'region::request-123',
    } };
    await captureRequestError(new Error('failed'), request, { routePath: '/orders/[id]' }, {
      title: 'Order lookup failed', severity: 'critical',
    });
    expect(events[0]).toMatchObject({
      title: 'Order lookup failed', method: 'GET', route: '/orders/[id]', framework: 'nextjs', severity: 'critical',
      requestId: 'region::request-123',
    });
    expect(events[0]).not.toHaveProperty('headers');
    expect(events[0]).not.toHaveProperty('path');
  });

  test('can opt in to stack traces through the environment', async () => {
    process.env.HAMSTER_INCLUDE_STACK = 'true';
    const { transport, events } = collector();
    init({ transports: [transport] });
    const error = new Error('failure');
    error.stack = 'Error: failure\n    at handler (route.ts:17:9)';
    await captureException(error);
    expect(events[0].stack).toContain('at handler (route.ts:17:9)');
  });

  test('logs a safe delivery failure and resolves without changing the app response', async () => {
    const warn = mock(() => {});
    console.warn = warn;
    init({ transports: [{ name: 'broken', async send() { throw new Error('private'); } }] });
    await captureRequestError('failed', { method: 'GET' }, { routePath: '/orders/[id]' });
    expect(warn).toHaveBeenCalledWith('Error alert delivery failed', expect.any(String), 'transport');
  });
});
