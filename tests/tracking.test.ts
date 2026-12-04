import { describe, expect, test } from 'bun:test';
import { createTracker, discordWebhook, type ErrorEvent, type TrackerOptions } from '../src/index.js';

const role = '123456789012345678';
const webhookUrl = 'https://discord.com/api/webhooks/123456789012345679/mock-token?thread_id=123456789012345680';

function withDiscord(
  respond: (request: Request) => Response | Promise<Response>,
  settings: Partial<Omit<TrackerOptions, 'transports'>> = {},
) {
  const requests: Request[] = [];
  const tracker = createTracker({
    service: 'checkout',
    environment: 'production',
    ...settings,
    transports: [discordWebhook({
      webhookUrl,
      roleIds: [role],
      includeGif: false,
      async fetch(input, init) {
        const request = new Request(input, init);
        requests.push(request);
        return respond(request);
      },
    })],
  });
  return { tracker, requests };
}

describe('Discord transport', () => {
  test('preserves technical error details alongside a custom summary', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }), { includeStack: true });
    const error = Object.assign(new Error('Connection refused', {
      cause: new TypeError('password=fixture-secret'),
    }), { code: 'ECONNREFUSED' });
    error.stack = 'Error: Connection refused\n    at chargeOrder (checkout.ts:42:7)';
    await tracker.captureError(error, { title: 'Payment failed', description: 'Review the gateway logs.' });
    const payload = await requests[0].json();
    expect(payload.embeds[0].description).toEndWith('Review the gateway logs.');
    expect(payload.embeds[0].fields[0].value).toContain('**Code** ECONNREFUSED');
    expect(payload.embeds[0].fields[0].value).toContain('**Message** Connection refused');
    expect(payload.embeds[0].fields[0].value).toContain('**Cause** TypeError: password=[REDACTED]');
    expect(payload.embeds[0].fields[3].value).toContain('at chargeOrder (checkout.ts:42:7)');
    expect(JSON.stringify(payload)).not.toContain('fixture-secret');
  });

  test('uses developer-defined text even when the original message is disabled', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }), {
      includeMessage: false,
    });
    const { captureError } = tracker;
    await captureError(new TypeError('private application error'), {
      title: ' Checkout | Payment failed ',
      description: ' Check the payment gateway. ',
    });
    const { embeds, allowed_mentions } = await requests[0].json();
    expect(embeds[0].title).toBe('Checkout | Payment failed');
    expect(embeds[0].description).toEndWith('\n\nCheck the payment gateway.');
    expect(allowed_mentions.roles).toEqual([]);
  });

  test('falls back to original error details when overrides are blank', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }));
    await tracker.captureError(new TypeError('Payment failed'), { title: ' ', description: '\n' });
    const { embeds } = await requests[0].json();
    expect(embeds[0].title).toBe('TypeError');
    expect(embeds[0].fields[0].value).toContain('**Message** Payment failed');
  });

  test('redacts custom text, enforces embed limits, and keeps optional stack frames', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }), { includeStack: true });
    const error = new Error('Use the custom description instead');
    error.stack = `Error: ${error.message}\n    at ${'f'.repeat(1600)}`;
    await tracker.captureError(error, {
      title: `token=title-secret ${'T'.repeat(280)}`,
      description: `password=description-secret ${'D'.repeat(3000)}`,
    });
    const packet = await requests[0].text();
    const { embeds: [embed] } = JSON.parse(packet);
    const fieldLength = embed.fields.reduce((sum: number, field: { name: string; value: string }) => {
      return sum + field.name.length + field.value.length;
    }, 0);
    expect(embed.title.length).toBe(256);
    expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(embed.title.length + embed.description.length + fieldLength).toBeLessThanOrEqual(6000);
    expect(embed.fields.find((field) => field.name === 'Stack trace').value).toContain('at fff');
    expect(packet).not.toContain('title-secret');
    expect(packet).not.toContain('description-secret');
    expect(embed.fields.find((field) => field.name === 'Stack trace').value).not.toContain(error.message);
  });

  test('only critical events ping the explicitly configured role', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }));
    await tracker.captureError(new Error('Hello @everyone <@&123456789012345677>'));
    const result = await tracker.captureError(new Error('Critical'), { severity: 'critical' });
    const regular = await requests[0].json();
    const critical = await requests[1].json();
    expect(regular.content).toBeUndefined();
    expect(regular.embeds[0].description).toStartWith('**🔎 Error · Needs investigation**');
    expect(regular.allowed_mentions).toEqual({ parse: [], roles: [] });
    expect(critical.content).toBe(`<@&${role}>`);
    expect(critical.allowed_mentions).toEqual({ parse: [], roles: [role] });
    expect(critical.embeds[0].fields[2].value).toBe(['```', `Event ID: ${result.eventId}`, '```'].join('\n'));
    expect(new URL(requests[0].url).searchParams.get('wait')).toBe('true');
    expect(new URL(requests[0].url).searchParams.get('thread_id')).toBe('123456789012345680');
    expect(requests[0].redirect).toBe('error');
  });

  test('redacts common secrets and bounds Discord payloads', async () => {
    const { tracker, requests } = withDiscord(() => new Response(null, { status: 204 }));
    await tracker.captureError(new Error(`Authorization: Bearer privateToken ${webhookUrl} ${'a'.repeat(12000)}`), {
      route: '/checkout?secret=query-secret',
    });
    const raw = await requests[0].text();
    expect(raw).not.toContain('privateToken');
    expect(raw).not.toContain('mock-token');
    expect(raw).not.toContain('query-secret');
    expect(JSON.parse(raw).embeds[0].fields[0].value.length).toBeLessThanOrEqual(1024);
  });

  test.each([
    () => new Response(null, { status: 429, headers: { 'Retry-After': '0.01' } }),
    () => Response.json({ retry_after: 0.01 }, { status: 429 }),
  ])('retries a rate-limited request once using Discord retry guidance', async (limitedResponse) => {
    let attempts = 0;
    const { tracker, requests } = withDiscord(() => {
      return ++attempts === 1 ? limitedResponse() : new Response(null, { status: 204 });
    });
    expect((await tracker.captureError('failure')).deliveries).toEqual([{ transport: 'discord', status: 'delivered' }]);
    expect(requests).toHaveLength(2);
  });

  test('declines a rate-limit delay beyond the deadline and preserves the cooldown', async () => {
    const { tracker, requests } = withDiscord(
      () => Response.json({ retry_after: 30 }, { status: 429 }),
      { timeoutMs: 100 },
    );
    for (let count = 0; count < 2; count++) {
      const result = await tracker.captureError('failure');
      expect(result.deliveries[0]).toMatchObject({ reason: 'rate_limit', statusCode: 429 });
    }
    expect(requests).toHaveLength(1);
  });

  test.each([401, 404, 429, 503])('caps retries for HTTP %i and excludes the response body', async (status) => {
    const { tracker, requests } = withDiscord(() => new Response('private upstream message', { status }));
    const result = await tracker.captureError('failure');
    expect(result.deliveries[0]).toMatchObject({ transport: 'discord', status: 'failed', statusCode: status });
    expect(requests.length).toBe(status === 503 ? 2 : 1);
    expect(JSON.stringify(result)).not.toContain('private upstream message');
  });

  test('reports a timeout and aborts the request', async () => {
    let aborted = false;
    const { tracker } = withDiscord((request) => new Promise((_, reject) => {
      request.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
    }), { timeoutMs: 25 });
    expect((await tracker.captureError('failure')).deliveries[0]).toMatchObject({ reason: 'timeout' });
    expect(aborted).toBe(true);
  });

  test('validates webhook host and role IDs without exposing the URL', () => {
    expect(() => discordWebhook({ webhookUrl: webhookUrl.replace('discord.com', 'example.com') }))
      .toThrow('Invalid Discord webhook URL');
    expect(() => discordWebhook({ webhookUrl, roleIds: ['@everyone'] })).toThrow('valid Discord role IDs');
  });
});

describe('tracker', () => {
  test('supports independent transports and strips stack message when disabled', async () => {
    let received: ErrorEvent | undefined;
    const tracker = createTracker({
      service: 'api',
      environment: 'production',
      includeMessage: false,
      includeStack: true,
      transports: [
        { name: 'custom', async send(event) { received = event; return { status: 'delivered' }; } },
        { name: 'broken', async send() { throw new Error('internal secret'); } },
      ],
    });
    const result = await tracker.captureError(new Error('private customer detail'));
    expect(received?.message).toBeUndefined();
    expect(received?.stack).toContain('at ');
    expect(received?.stack).not.toContain('private customer detail');
    expect(result.deliveries).toEqual([
      { transport: 'custom', status: 'delivered' },
      { transport: 'broken', status: 'failed', reason: 'transport' },
    ]);
  });

  test('bounds concurrent delivery and normalizes hostile thrown values', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const tracker = createTracker({
      service: 'api',
      environment: 'production',
      maxInFlight: 1,
      transports: [{
        name: 'blocking',
        async send(event) {
          expect(event.message).toBe('Unknown error');
          await pending;
          return { status: 'delivered' };
        },
      }],
    });
    const hostile = { get message(): string { throw new Error('getter failure'); } };
    const first = tracker.captureError(hostile);
    expect((await tracker.captureError(hostile)).deliveries[0]).toMatchObject({ reason: 'capacity' });
    release();
    expect((await first).deliveries[0]).toMatchObject({ status: 'delivered' });
  });
});
