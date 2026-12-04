import { describe, expect, test } from 'bun:test';
import { createTracker, type ErrorEvent, type TrackerOptions, type Transport } from '../src/index.js';

function fixture(settings: Partial<TrackerOptions> = {}) {
  const events: ErrorEvent[] = [];
  const transport: Transport = {
    name: 'collector',
    async send(event) {
      events.push(event);
      return { status: 'delivered' };
    },
  };
  const options = { service: 'api', environment: 'test', transports: [transport], ...settings };
  return { events, options };
}

describe('tracker configuration and normalized events', () => {
  test('rejects initialization in a browser context', () => {
    const window = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
      Object.defineProperty(globalThis, 'document', { value: {}, configurable: true });
      expect(() => createTracker(fixture().options)).toThrow('must run on the server');
    } finally {
      if (window) Object.defineProperty(globalThis, 'window', window);
      else Reflect.deleteProperty(globalThis, 'window');
      if (document) Object.defineProperty(globalThis, 'document', document);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });

  test.each([
    ['empty service', { service: ' ' }],
    ['empty environment', { environment: ' ' }],
    ['no transports', { transports: [] }],
  ])('rejects %s', (_, options) => {
    expect(() => createTracker(fixture(options).options)).toThrow(TypeError);
  });

  test.each([
    ['zero timeout', { timeoutMs: 0 }],
    ['fractional timeout', { timeoutMs: 1.5 }],
    ['timeout above maximum', { timeoutMs: 30001 }],
    ['non-finite capacity', { maxInFlight: Infinity }],
    ['capacity above maximum', { maxInFlight: 129 }],
  ])('rejects %s', (_, options) => {
    expect(() => createTracker(fixture(options).options)).toThrow(RangeError);
  });

  test.each([
    [null, 'Unknown error'], [undefined, 'Unknown error'], [13, 'Unknown error'],
    [Symbol('diagnostic'), 'Unknown error'], ['plain string', 'plain string'],
    [{ message: 'structured error' }, 'structured error'],
  ])('normalizes a thrown value to a safe message', async (input, expected) => {
    const { events, options } = fixture();
    await createTracker(options).captureError(input);
    expect(events[0].message).toBe(expected);
  });

  test('sends immutable events with unique IDs, trimmed data and no raw request fields', async () => {
    const { events, options } = fixture({ service: ' api ', environment: ' staging ' });
    const { captureError } = createTracker(options);
    const context = {
      route: '/checkout/[id]#omit', title: ' test ', description: ' details ',
      body: { customer: 'do not copy' }, headers: { authorization: 'do not copy' },
    };
    const first = await captureError(new Error('failure'), context);
    const second = await captureError(new Error('failure'), context);
    expect(first.eventId).not.toBe(second.eventId);
    expect(Object.isFrozen(events[0])).toBe(true);
    expect(events[0]).toMatchObject({
      id: first.eventId, service: 'api', environment: 'staging', severity: 'error',
      route: '/checkout/[id]', title: 'test', description: 'details',
    });
    expect(Date.parse(events[0].timestamp)).toBeGreaterThan(0);
    expect(events[0]).not.toHaveProperty('body');
    expect(events[0]).not.toHaveProperty('headers');
  });

  test('truncates Unicode without cutting an emoji in half', async () => {
    const { events, options } = fixture();
    await createTracker(options).captureError(new Error('failure'), { title: 'a'.repeat(254) + '😀end' });
    expect(events[0].title).toBe('a'.repeat(254) + '…');
  });
});

describe('transport isolation and deadlines', () => {
  test('keeps earlier successful outcomes when another transport reaches its deadline', async () => {
    let abortObserved = false;
    const tracker = createTracker(fixture({
      timeoutMs: 50,
      transports: [
        { name: 'fast', async send() { return { status: 'delivered' }; } },
        {
          name: 'slow',
          async send(_, signal, deadline) {
            expect(deadline).toBeGreaterThan(performance.now());
            await new Promise<void>((resolve) => signal.addEventListener('abort', () => {
              abortObserved = true;
              resolve();
            }, { once: true }));
            return { status: 'delivered' };
          },
        },
      ],
    }).options);
    expect((await tracker.captureError('failure')).deliveries).toEqual([
      { transport: 'fast', status: 'delivered' },
      { transport: 'slow', status: 'failed', reason: 'timeout' },
    ]);
    expect(abortObserved).toBe(true);
  });

  test('returns on deadline even if a transport ignores cancellation, then releases capacity when it settles', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const tracker = createTracker(fixture({
      timeoutMs: 30,
      maxInFlight: 1,
      transports: [{ name: 'stubborn', async send() { await pending; return { status: 'delivered' }; } }],
    }).options);
    expect((await tracker.captureError('first')).deliveries[0]).toMatchObject({ reason: 'timeout' });
    expect((await tracker.captureError('second')).deliveries[0]).toMatchObject({ reason: 'capacity' });
    finish();
    await Bun.sleep(0);
    expect((await tracker.captureError('third')).deliveries[0]).toMatchObject({ status: 'delivered' });
  });
});
