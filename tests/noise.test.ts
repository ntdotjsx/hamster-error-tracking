import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import {
  captureException,
  createTracker,
  defaultNoiseRules,
  discordWebhook,
  extractStackFrames,
  init,
  type ErrorEvent,
  type Transport,
} from '../src/index.js';

const envKeys = [
  'DISCORD_WEBHOOK_URL',
  'DISCORD_NOISE_WEBHOOK_URL',
  'DISCORD_DEVELOPER_ROLE_ID',
  'HAMSTER_SERVICE_NAME',
  'NODE_ENV',
] as const;
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const primaryWebhook = 'https://discord.com/api/webhooks/123456789012345679/primary-token';
const noiseWebhook = 'https://discord.com/api/webhooks/123456789012345680/noise-token';

beforeEach(() => {
  init({ enabled: false });
  for (const key of envKeys) delete process.env[key];
});

afterEach(() => {
  init({ enabled: false });
  globalThis.fetch = originalFetch;
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function collector(name = 'collector') {
  const events: ErrorEvent[] = [];
  const transport: Transport = {
    name,
    async send(event) {
      events.push(event);
      return { status: 'delivered' };
    },
  };
  return { events, transport };
}

function makeBrowserError(message: string, stack?: string, name = 'TypeError') {
  const err = new Error(message);
  err.name = name;
  err.stack = stack;
  return err;
}

describe('stack frame extraction', () => {
  test('extracts both V8 and Safari/WebKit stack frames without matching error headers', () => {
    const safariStack = [
      "TypeError: undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://1234-5678/inpage.js:1:42',
      'global code@https://pos.jeju.com/_next/static/chunks/login.js:1:99',
    ].join('\n');
    expect(extractStackFrames(safariStack)).toEqual([
      'injected@safari-web-extension://1234-5678/inpage.js:1:42',
      'global code@https://pos.jeju.com/_next/static/chunks/login.js:1:99',
    ]);

    const v8Stack = [
      'Error: invalid email user@example.com failed',
      '    at login (https://pos.jeju.com/app.js:12:5)',
    ].join('\n');
    expect(extractStackFrames(v8Stack)).toEqual([
      '    at login (https://pos.jeju.com/app.js:12:5)',
    ]);
  });
});

describe('browser noise classification', () => {
  test('classifies Safari wallet-injection error without stack as low-confidence noise by default', async () => {
    const { events, transport } = collector();
    const tracker = createTracker({ service: 'jeju-pos', environment: 'production', transports: [transport] });

    const error = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      undefined,
    );
    const result = await tracker.captureError(error, { route: '/login', framework: 'react-client' });

    expect(result.classification).toBe('noise');
    expect(result.noise).toEqual({
      rule: 'wallet-injection',
      confidence: 'low',
      reason: 'matched rule "wallet-injection" (no stack trace; confidence=low)',
    });
    expect(result.dropped).toBeUndefined();
    expect(events[0]).toMatchObject({
      classification: 'noise',
      noise: {
        rule: 'wallet-injection',
        confidence: 'low',
      },
      stack: undefined,
    });
  });

  test('uses raw stack for classification even when includeStack is false', async () => {
    const { events, transport } = collector();
    const tracker = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [transport],
      includeStack: false,
    });

    const extensionErr = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://abcd-ef01/inpage.js:1:12',
    );
    const result = await tracker.captureError(extensionErr);

    expect(result.classification).toBe('noise');
    expect(result.noise).toEqual({
      rule: 'wallet-injection',
      confidence: 'high',
      reason: 'matched rule "wallet-injection" (no first-party frames)',
    });
    expect(events[0].stack).toBeUndefined();
  });

  test('does not classify wallet error as noise when a first-party frame is present', async () => {
    const { events, transport } = collector();
    const tracker = createTracker({ service: 'jeju-pos', environment: 'production', transports: [transport] });

    const appErr = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'login@https://pos.jeju.com/_next/static/chunks/login.js:42:7',
    );
    const result = await tracker.captureError(appErr);

    expect(result.classification).toBe('actionable');
    expect(result.noise).toBeUndefined();
    expect(events[0].classification).toBe('actionable');
  });

  test('respects firstPartyHosts so third-party scripts are classified as noise while app hosts stay actionable', async () => {
    const { transport } = collector();
    const tracker = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [transport],
      noise: { firstPartyHosts: ['https://pos.jeju.com'] },
    });

    const thirdParty = makeBrowserError(
      "Cannot set properties of undefined (setting 'window.ethereum')",
      '    at init (https://cdn.thirdparty.example/widget.js:1:20)',
    );
    const firstParty = makeBrowserError(
      "Cannot set properties of undefined (setting 'window.ethereum')",
      '    at init (https://pos.jeju.com/_next/static/app.js:1:20)',
    );

    expect((await tracker.captureError(thirdParty)).classification).toBe('noise');
    expect((await tracker.captureError(firstParty)).classification).toBe('actionable');
  });

  test('classifies extension-script errors across Chrome and Firefox unless mixed with first-party frames', async () => {
    const { transport } = collector();
    const tracker = createTracker({ service: 'jeju-pos', environment: 'production', transports: [transport] });

    const chromeExt = makeBrowserError(
      'Cannot read properties of null',
      'TypeError: Cannot read properties of null\n    at inject (chrome-extension://abcdefghijklmnop/content.js:1:10)',
    );
    const mozExt = makeBrowserError(
      'something failed',
      'fn@moz-extension://1111-2222/content.js:4:9',
    );
    const mixed = makeBrowserError(
      'something failed',
      [
        '    at inject (chrome-extension://abcdefghijklmnop/content.js:1:10)',
        '    at handler (https://pos.jeju.com/app.js:22:3)',
      ].join('\n'),
    );

    expect((await tracker.captureError(chromeExt)).noise?.rule).toBe('extension-script');
    expect((await tracker.captureError(mozExt)).noise?.rule).toBe('extension-script');
    expect((await tracker.captureError(mixed)).classification).toBe('actionable');
  });

  test('mode drop skips transports only for high-confidence noise and still invokes onNoise', async () => {
    const { events, transport } = collector();
    const observed: ErrorEvent[] = [];
    const tracker = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [transport],
      noise: {
        mode: 'drop',
        onNoise: (event) => { observed.push(event); },
      },
    });

    const highConfidence = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://uuid/inpage.js:1:1',
    );
    const lowConfidence = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      undefined,
    );

    const droppedResult = await tracker.captureError(highConfidence);
    expect(droppedResult.dropped).toBe(true);
    expect(droppedResult.deliveries).toEqual([]);
    expect(events).toHaveLength(0);

    const labeledResult = await tracker.captureError(lowConfidence);
    expect(labeledResult.dropped).toBeUndefined();
    expect(labeledResult.deliveries).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(observed).toHaveLength(2);
  });

  test('can disable noise classification with noise: false and isolates throwing rules/callbacks', async () => {
    const { transport } = collector();
    const disabled = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [transport],
      noise: false,
    });
    const err = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://uuid/inpage.js:1:1',
    );
    expect((await disabled.captureError(err)).classification).toBe('actionable');

    const resilient = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [transport],
      noise: {
        rules: [
          { name: 'broken', test: () => { throw new Error('boom'); } },
          ...defaultNoiseRules,
        ],
        onNoise: () => { throw new Error('hook failed'); },
      },
    });
    const res = await resilient.captureError(err);
    expect(res.classification).toBe('noise');
    expect(res.deliveries[0].status).toBe('delivered');
  });
});

describe('Discord noise formatting and routing', () => {
  test('renders noise label, muted color, no GIF, no role ping even when critical, and Reason in Diagnostics', async () => {
    let sentBody: Record<string, any> | undefined;
    const mockFetch = Object.assign(
      async (_: string | URL | Request, initReq?: RequestInit) => {
        sentBody = JSON.parse(String(initReq?.body));
        return new Response(null, { status: 204 });
      },
      { preconnect: originalFetch.preconnect },
    );
    const tracker = createTracker({
      service: 'jeju-pos',
      environment: 'production',
      transports: [discordWebhook({
        webhookUrl: primaryWebhook,
        roleIds: ['123456789012345678'],
        includeGif: true,
        fetch: mockFetch,
      })],
    });

    const err = makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://uuid/inpage.js:1:1',
    );
    await tracker.captureError(err, { title: 'Web | Uncaught browser error', severity: 'critical', route: '/login' });

    expect(sentBody).toBeDefined();
    expect(sentBody!.content).toBeUndefined();
    expect(sentBody!.allowed_mentions).toEqual({ parse: [], roles: [] });
    expect(sentBody!.embeds[0].description).toBe('**🔇 Browser noise · Likely non-actionable**');
    expect(sentBody!.embeds[0].color).toBe(0x6c757d);
    expect(sentBody!.embeds[0].thumbnail).toBeUndefined();
    expect(sentBody!.embeds[0].fields[2].value).toContain('Reason: matched rule "wallet-injection" (no first-party frames)');
  });

  test('routes noise events to DISCORD_NOISE_WEBHOOK_URL while actionable events go to DISCORD_WEBHOOK_URL', async () => {
    process.env.DISCORD_WEBHOOK_URL = primaryWebhook;
    process.env.DISCORD_NOISE_WEBHOOK_URL = noiseWebhook;
    const calls: string[] = [];
    const mockFetch = Object.assign(
      mock(async (input: string | URL | Request) => {
        calls.push(String(input));
        return new Response(null, { status: 204 });
      }),
      { preconnect: originalFetch.preconnect },
    );
    globalThis.fetch = mockFetch;

    init({ service: 'jeju-pos', environment: 'production' });
    await captureException(new Error('Real server failure'));
    await captureException(makeBrowserError(
      "undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
      'injected@safari-web-extension://uuid/inpage.js:1:1',
    ));

    expect(calls).toEqual([
      `${primaryWebhook}?wait=true`,
      `${noiseWebhook}?wait=true`,
    ]);
  });
});
