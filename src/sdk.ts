import { discordWebhook } from './discord.js';
import { createTracker, type CaptureContext, type CaptureResult, type Tracker, type TrackerOptions } from './tracker.js';

declare const process: { env: Record<string, string | undefined> } | undefined;

export interface InitOptions extends Partial<TrackerOptions> {
  /** Uses DISCORD_WEBHOOK_URL by default. */
  webhookUrl?: string;
  /** Optional Discord webhook URL for browser noise alerts. Uses DISCORD_NOISE_WEBHOOK_URL by default. */
  noiseWebhookUrl?: string;
  /** Uses DISCORD_DEVELOPER_ROLE_ID by default. */
  roleIds?: readonly string[];
  /** Include status reaction GIFs on the default Discord transport. Default: true. */
  includeGif?: boolean;
  /** Uses VERCEL_GIT_COMMIT_SHA by default. */
  release?: string;
  enabled?: boolean;
}

// Next.js can load the SDK in both instrumentation and route bundles.
const clientKey = Symbol.for('hamster-error-tracking.default-client.v1');
const runtime = globalThis as typeof globalThis & {
  [clientKey]?: { tracker: Tracker; release?: string };
};

/** Initialize the default tracker once per server runtime. Explicit transports replace the default Discord transport. */
export function init(options: InitOptions = {}): void {
  if (options.enabled === false) {
    delete runtime[clientKey];
    return;
  }

  const env = typeof process === 'undefined' ? {} : process.env;
  const webhookUrl = options.webhookUrl ?? env.DISCORD_WEBHOOK_URL;
  const noiseWebhookUrl = options.noiseWebhookUrl ?? env.DISCORD_NOISE_WEBHOOK_URL;
  const roleId = env.DISCORD_DEVELOPER_ROLE_ID;
  const transports = options.transports ?? (webhookUrl
    ? [discordWebhook({
      webhookUrl,
      roleIds: options.roleIds ?? (roleId ? [roleId] : []),
      includeGif: options.includeGif,
    })]
    : []);
  const noiseTransports = options.noiseTransports ?? (!options.transports && noiseWebhookUrl
    ? [discordWebhook({
      webhookUrl: noiseWebhookUrl,
      roleIds: [],
      includeGif: false,
    })]
    : undefined);

  if (transports.length === 0) {
    delete runtime[clientKey];
    return;
  }

  runtime[clientKey] = {
    tracker: createTracker({
      service: options.service ?? (env.HAMSTER_SERVICE_NAME || env.npm_package_name || 'app'),
      environment: options.environment ?? (env.VERCEL_ENV || env.NODE_ENV || 'development'),
      transports,
      noiseTransports,
      noise: options.noise,
      timeoutMs: options.timeoutMs,
      maxInFlight: options.maxInFlight,
      includeMessage: options.includeMessage,
      includeStack: options.includeStack ?? env.HAMSTER_INCLUDE_STACK === 'true',
    }),
    release: options.release ?? env.VERCEL_GIT_COMMIT_SHA,
  };
}

/** Capture an error with the default tracker. Resolves to undefined when tracking is disabled or unconfigured. */
export async function captureException(error: unknown, context: CaptureContext = {}): Promise<CaptureResult | undefined> {
  const client = runtime[clientKey];
  return client?.tracker.captureError(error, { ...context, release: context.release ?? client.release });
}

export const captureError = captureException;

/** Next.js Node.js onRequestError hook. Accepts optional overrides when called from a custom hook. */
export async function captureRequestError(
  error: unknown,
  request: { method: string; headers?: Record<string, string | string[]> },
  context: { routePath: string },
  details?: CaptureContext,
): Promise<void> {
  const requestId = request.headers?.['x-vercel-id'] ?? request.headers?.['x-request-id'];
  const result = await captureException(error, {
    framework: 'nextjs',
    method: request.method,
    route: context.routePath,
    requestId: typeof requestId === 'string' && /^[a-z0-9._:-]{1,120}$/i.test(requestId) ? requestId : undefined,
    ...details,
  });
  if (!result) return;
  for (const delivery of result.deliveries) {
    if (delivery.status === 'failed') {
      console.warn('Error alert delivery failed', result.eventId, delivery.reason);
    }
  }
}
