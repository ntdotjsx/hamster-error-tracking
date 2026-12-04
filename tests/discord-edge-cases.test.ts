import { describe, expect, test } from 'bun:test';
import { createTracker, discordWebhook } from '../src/index.js';

const webhook = 'https://discord.com/api/v10/webhooks/123456789012345679/test-only';
const firstRole = '123456789012345678';
const secondRole = '123456789012345680';

function harness(
  respond: (attempt: number) => Response | Promise<Response>,
  options: { roleIds?: string[]; timeoutMs?: number; webhookUrl?: string } = {},
) {
  const requests: Request[] = [];
  const tracker = createTracker({
    service: 'api',
    environment: 'test',
    timeoutMs: options.timeoutMs,
    transports: [discordWebhook({
      webhookUrl: options.webhookUrl ?? webhook,
      roleIds: options.roleIds,
      includeGif: false,
      async fetch(input, init) {
        requests.push(new Request(input, init));
        return respond(requests.length);
      },
    })],
  });
  return { ...tracker, requests };
}

describe('webhook configuration and payload', () => {
  test.each([
    ['relative URL', '/api/webhooks/123456789012345679/test-only'],
    ['plain HTTP', webhook.replace('https:', 'http:')],
    ['lookalike host', webhook.replace('discord.com', 'discord.com.example.org')],
    ['credentials', webhook.replace('discord.com', 'user:pass@discord.com')],
    ['nonstandard port', webhook.replace('discord.com', 'discord.com:444')],
    ['extra path segment', webhook + '/extra'],
    ['invalid thread ID', webhook + '?thread_id=abc'],
    ['fragment', webhook + '#fragment'],
  ])('rejects a webhook with %s without echoing its secret', (_, webhookUrl) => {
    expect(() => discordWebhook({ webhookUrl })).toThrow(/^Invalid Discord webhook URL$/);
  });

  test('sends a JSON POST with protected query parameters and de-duplicated roles', async () => {
    const { captureError, requests } = harness(() => Response.json({ id: 'test-message' }), {
      webhookUrl: webhook + '?wait=false&unrelated=omit&thread_id=123456789012345681',
      roleIds: [firstRole, secondRole, firstRole],
    });
    const result = await captureError(new Error('outage'), {
      title: 'Outage <@&123456789012345678>',
      description: 'Check the service. @everyone',
      severity: 'critical',
      statusCode: 503,
      route: '/api/outage?raw=discard#fragment',
      method: 'POST',
      requestId: 'request123',
      framework: 'nextjs',
      release: 'release123',
    });
    const [request] = requests;
    const url = new URL(request.url);
    const packet = await request.json();
    expect(request.method).toBe('POST');
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(url.searchParams.toString()).toBe('thread_id=123456789012345681&wait=true');
    expect(packet.content).toBe(`<@&${firstRole}> <@&${secondRole}>`);
    expect(packet.embeds).toHaveLength(1);
    expect(packet.embeds[0].description).toStartWith('**🚨 Critical incident · HTTP 503**\n');
    expect(packet.allowed_mentions).toEqual({ parse: [], roles: [firstRole, secondRole] });
    expect(packet.embeds[0].title).not.toContain('<@');
    expect(packet.embeds[0].fields).toEqual([{
      name: 'Error',
      value: '**Type** Error\n**Message** outage',
      inline: false,
    }, {
      name: 'Context',
      value: '**Service** api\n**Environment** test\n**Severity** critical\n**Framework** nextjs',
      inline: false,
    }, {
      name: 'Diagnostics',
      value: [
        '```', `Event ID: ${result.eventId}`, 'Request ID: request123', 'Route: POST /api/outage',
        'Release: release123', '```',
      ].join('\n'),
      inline: false,
    }]);
    expect(result.deliveries).toEqual([{ transport: 'discord', status: 'delivered' }]);
  });

  test('accepts ten distinct roles and rejects eleven', () => {
    const roleIds = Array.from({ length: 11 }, (_, index) => String(123456789012345678n + BigInt(index)));
    expect(() => discordWebhook({ webhookUrl: webhook, roleIds: roleIds.slice(0, 10) })).not.toThrow();
    expect(() => discordWebhook({ webhookUrl: webhook, roleIds })).toThrow('up to 10 valid Discord role IDs');
  });

  test('delivers a critical alert without a ping when no role is configured', async () => {
    const { captureError, requests } = harness(() => new Response(null, { status: 204 }));
    await captureError('outage', { severity: 'critical' });
    const packet = await requests[0].json();
    expect(packet.content).toBeUndefined();
    expect(packet.allowed_mentions).toEqual({ parse: [], roles: [] });
    expect(packet.embeds[0].color).toBe(0xe33232);
  });

  test('keeps diagnostics in a single fenced block even when metadata contains line breaks and backticks', async () => {
    const { captureError, requests } = harness(() => Response.json({ id: 'test-message' }));
    await captureError('fixture', {
      requestId: 'abc```\n@everyone',
      route: '/api/<id>',
      release: 'tag\twith\nwhitespace',
    });
    const { embeds, allowed_mentions } = await requests[0].json();
    const diagnostics = embeds[0].fields[2].value;
    expect(diagnostics.match(/```/g)).toEqual(['```', '```']);
    expect(diagnostics).toContain('Request ID: abcˋˋˋ @everyone\nRoute: /api/<id>\nRelease: tag with whitespace');
    expect(allowed_mentions).toEqual({ parse: [], roles: [] });
  });

  test('reports an HTTP method without adding an empty Route to diagnostics', async () => {
    const { captureError, requests } = harness(() => new Response(null, { status: 204 }));
    const result = await captureError(new Error('fixture'), { method: 'GET' });
    const { embeds } = await requests[0].json();
    expect(embeds[0].fields[2].value).toBe(['```', `Event ID: ${result.eventId}`, '```'].join('\n'));
    expect(embeds[0].fields[1].value).toContain('**Method** GET');
  });
});

describe('retry and failure boundaries', () => {
  test('uses body guidance when a Retry-After header is invalid', async () => {
    const { captureError, requests } = harness((attempt) => attempt === 1
      ? Response.json({ retry_after: 0 }, { status: 429, headers: { 'Retry-After': 'invalid' } })
      : new Response(null, { status: 204 }));
    expect((await captureError('error')).deliveries[0]).toMatchObject({ status: 'delivered' });
    expect(requests).toHaveLength(2);
  });

  test.each([
    ['negative', -2],
    ['nonnumeric', 'not-a-delay'],
    ['wrong type', { wait: 1 }],
    ['missing', undefined],
  ])('rejects %s retry guidance without resending', async (_, retry_after) => {
    const { captureError, requests } = harness(() => Response.json({ retry_after }, { status: 429 }));
    expect((await captureError('error')).deliveries[0]).toMatchObject({ reason: 'rate_limit', statusCode: 429 });
    expect(requests).toHaveLength(1);
  });

  test('does not retry again when the single retry is rate limited', async () => {
    const { captureError, requests } = harness(() => Response.json({ retry_after: 0 }, { status: 429 }));
    expect((await captureError('error')).deliveries[0]).toMatchObject({ reason: 'rate_limit' });
    expect(requests).toHaveLength(2);
  });

  test('reuses the same event ID and payload when a transient failure is retried', async () => {
    const { captureError, requests } = harness((attempt) => new Response(null, { status: attempt === 1 ? 502 : 204 }));
    expect((await captureError('error')).deliveries[0]).toMatchObject({ status: 'delivered' });
    expect(requests).toHaveLength(2);
    expect(await requests[0].text()).toBe(await requests[1].text());
  });

  test('skips a transient retry whose delay cannot fit the budget', async () => {
    const { captureError, requests } = harness(() => new Response(null, { status: 504 }), { timeoutMs: 80 });
    expect((await captureError('error')).deliveries[0]).toMatchObject({ reason: 'http', statusCode: 504 });
    expect(requests).toHaveLength(1);
  });

  test('reports an ambiguous network failure once, without exposing the underlying error', async () => {
    const { captureError, requests } = harness(() => { throw new Error('private network diagnostic'); });
    const result = await captureError('error');
    expect(result.deliveries).toEqual([{ transport: 'discord', status: 'failed', reason: 'network' }]);
    expect(requests).toHaveLength(1);
  });
});
