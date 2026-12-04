import { expect, test } from 'bun:test';
import { createTracker, discordWebhook, type CaptureContext } from '../src/index.js';

const baseUrl = 'https://discord.com/api/webhooks/123456789012345679/mock-token';
const roleId = '123456789012345678';

async function alert(error: unknown, context: CaptureContext = {}, includeGif = true) {
  let packet: {
    content?: string;
    allowed_mentions: { roles: string[] };
    embeds: { description: string; thumbnail?: { url: string }; fields: { name: string; value: string }[] }[];
  } | undefined;
  const { captureError } = createTracker({
    service: 'test',
    environment: 'test',
    transports: [discordWebhook({
      webhookUrl: baseUrl,
      roleIds: [roleId],
      includeGif,
      async fetch(_, init) {
        packet = JSON.parse(String(init?.body));
        return new Response(null, { status: 204 });
      },
    })],
  });
  const result = await captureError(error, context);
  expect(result.deliveries[0].status).toBe('delivered');
  if (!packet) throw new Error('No Discord payload');
  const [embed] = packet.embeds;
  return {
    embed,
    status: embed.description.split('\n')[0].slice(2, -2),
    roles: packet.allowed_mentions.roles,
    content: packet.content,
  };
}

test.each([
  [undefined, '🔎 Error · Needs investigation', 'cat-with-tongue-eat-it-up.gif'],
  [400, '😬 Client error · HTTP 400', 'cat-filter.gif'],
  [499, '😬 Client error · HTTP 499', 'cat-filter.gif'],
  [500, '⚠️ Server error · HTTP 500', 'ralph-wiggum-the-simpsons.gif'],
  [599, '⚠️ Server error · HTTP 599', 'ralph-wiggum-the-simpsons.gif'],
] as const)('matches HTTP status %s with the expected label and GIF', async (statusCode, label, filename) => {
  const { status, embed, roles, content } = await alert(new Error('fixture'), { statusCode });
  expect(status).toBe(label);
  expect(embed.thumbnail?.url).toEndWith(filename);
  expect(roles).toEqual([]);
  expect(content).toBeUndefined();
});

test('critical severity takes priority over the HTTP category and still allows the configured role', async () => {
  const { status, embed, roles, content } = await alert(new Error('fixture'), {
    statusCode: 429,
    severity: 'critical',
  });
  expect(status).toBe('🚨 Critical incident · HTTP 429');
  expect(embed.thumbnail?.url).toEndWith('ralph-wiggum-the-simpsons.gif');
  expect(roles).toEqual([roleId]);
  expect(content).toBe(`<@&${roleId}>`);
});

test('critical alerts without a known HTTP status keep the critical label and GIF', async () => {
  const { status, embed } = await alert(new Error('fixture'), { severity: 'critical' });
  expect(status).toBe('🚨 Critical incident');
  expect(embed.thumbnail?.url).toEndWith('ralph-wiggum-the-simpsons.gif');
});

test('uses the explicit status first, then the error statusCode, then the error status', async () => {
  const error = { statusCode: 503, status: 403 };
  expect((await alert(error, { statusCode: 404 })).status).toBe('😬 Client error · HTTP 404');
  expect((await alert(error)).status).toBe('⚠️ Server error · HTTP 503');
  expect((await alert({ statusCode: 200, status: 403 })).status).toBe('😬 Client error · HTTP 403');
});

test.each([200, 600, 500.5, NaN, '503'])('ignores invalid and non-error status %s', async (status) => {
  expect((await alert({ status })).status).toBe('🔎 Error · Needs investigation');
});

test('ignores a throwing status accessor and still captures the fallback status', async () => {
  const error = { get statusCode() { throw new Error('getter'); }, status: 503 };
  expect((await alert(error)).status).toBe('⚠️ Server error · HTTP 503');
});

test('disabling GIFs keeps the status label and omits embed images', async () => {
  const { status, embed } = await alert(new Error('fixture'), { statusCode: 403 }, false);
  expect(status).toBe('😬 Client error · HTTP 403');
  expect(embed.thumbnail).toBeUndefined();
});
