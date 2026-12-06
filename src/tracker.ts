import {
  classifyNoise, compileNoiseOptions, extractStackFrames,
  type Classification, type NoiseMatch, type NoiseOptions,
} from './noise.js';

export type Severity = 'error' | 'critical';

export interface CaptureContext {
  /** Custom alert title. Trimmed and limited to 256 characters. */
  title?: string;
  /** Custom alert summary. Trimmed and limited to 2400 characters. */
  description?: string;
  severity?: Severity;
  /** HTTP error status, from 400 to 599. Defaults to a numeric statusCode or status on the error. */
  statusCode?: number;
  route?: string;
  method?: string;
  requestId?: string;
  release?: string;
  framework?: string;
}

export interface ErrorEvent extends Readonly<CaptureContext> {
  readonly id: string;
  readonly timestamp: string;
  readonly service: string;
  readonly environment: string;
  readonly severity: Severity;
  readonly classification: Classification;
  readonly noise?: NoiseMatch;
  readonly name: string;
  readonly message?: string;
  readonly errorCode?: string;
  readonly cause?: string;
  readonly stack?: string;
}

export type DeliveryOutcome =
  | { status: 'delivered' }
  | { status: 'failed'; reason: 'timeout' | 'capacity' | 'rate_limit' | 'http' | 'network' | 'transport'; statusCode?: number };

export interface Transport {
  readonly name: string;
  send(event: ErrorEvent, signal: AbortSignal, deadline: number): Promise<DeliveryOutcome>;
}

export interface TrackerOptions {
  service: string;
  environment: string;
  transports: readonly Transport[];
  /** Total per-event delivery budget, including retries. Default: 2000. */
  timeoutMs?: number;
  /** Maximum in-flight sends for each tracker instance. Default: 8. */
  maxInFlight?: number;
  /** Error text can contain application data. Default: true. */
  includeMessage?: boolean;
  /** Opt in to bounded stack traces. Default: false. */
  includeStack?: boolean;
  /** Browser noise classification options. Enabled by default in 'label' mode; set false to disable. */
  noise?: NoiseOptions | false;
  /** Optional dedicated transports used only for events classified as noise. */
  noiseTransports?: readonly Transport[];
}

export interface CaptureResult {
  eventId: string;
  classification: Classification;
  noise?: NoiseMatch;
  dropped?: boolean;
  deliveries: Array<{ transport: string } & DeliveryOutcome>;
}

export interface Tracker {
  captureError(error: unknown, context?: CaptureContext): Promise<CaptureResult>;
}

function sanitize(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.slice(0, 16384)
    .replace(/https?:\/\/[^\s/<>"']+\/(?:api\/(?:v\d+\/)?)?webhooks\/\d+\/[^\s<>"')\x60]+/gi, '[REDACTED WEBHOOK]')
    .replace(/\b(?:https?|postgres(?:ql)?|redis|mysql|mongodb(?:\+srv)?):\/\/[^/\s]+@/gi, '[REDACTED CREDENTIALS]@')
    .replace(/\b(?:bearer|basic)\s+[a-z0-9._~+/=\-]+/gi, '[REDACTED AUTHORIZATION]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED JWT]')
    .replace(/\b(?:gh[pousr]_|github_pat_|npm_|sk_live_|xox[baprs]-)[A-Za-z0-9_-]+\b/g, '[REDACTED TOKEN]')
    .replace(/(\b(?:password|passwd|token|secret|api[_-]?key|cookie)["']?\s*[:=]\s*)(?:"[^"]*"?|'[^']*'?|[^\s,;}&]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/[^\s?#<>"']+)\?[^\s<>"']*/gi, '$1')
    .trim();
  if (!text) return undefined;
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function readErrorProperty(error: unknown, key: string): unknown {
  try {
    if (typeof error === 'object' && error !== null) return Reflect.get(error, key);
  } catch {
    // Error getters and proxies can throw while being inspected.
  }
  return undefined;
}

function httpErrorStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599) return value;
  return undefined;
}

function causeSummary(error: unknown): string | undefined {
  const cause = readErrorProperty(error, 'cause');
  const name = sanitize(readErrorProperty(cause, 'name'), 80);
  const message = sanitize(readErrorProperty(cause, 'message'), 280) ?? sanitize(cause, 280);
  return [name, message].filter(Boolean).join(': ') || undefined;
}

function boundedInteger(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function createTracker(options: TrackerOptions): Tracker {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    throw new Error('hamster-error-tracking must run on the server');
  }
  const service = sanitize(options.service, 100);
  const environment = sanitize(options.environment, 64);
  if (!service || !environment || options.transports.length === 0) {
    throw new TypeError('A service, environment, and at least one transport are required');
  }
  const transports = [...options.transports];
  const noiseTransports = options.noiseTransports ? [...options.noiseTransports] : [];
  const noiseConfig = compileNoiseOptions(options.noise);
  const timeoutMs = boundedInteger(options.timeoutMs ?? 2000, 1, 30000, 'timeoutMs');
  const maxInFlight = boundedInteger(options.maxInFlight ?? 8, 1, 128, 'maxInFlight');
  const includeMessage = options.includeMessage ?? true;
  const includeStack = options.includeStack ?? false;
  let inFlight = 0;

  return {
    async captureError(error, context = {}) {
      const rawStack = sanitize(readErrorProperty(error, 'stack'), 16384);
      const displayStack = includeStack ? sanitize(readErrorProperty(error, 'stack'), 1400) : undefined;
      const frames = extractStackFrames(displayStack).join('\n');
      const name = sanitize(readErrorProperty(error, 'name'), 100) ?? 'Error';
      const rawMessage = sanitize(readErrorProperty(error, 'message'), 900) ?? sanitize(error, 900);
      const route = sanitize(context.route?.split(/[?#]/, 1)[0], 200);
      const framework = sanitize(context.framework, 48);
      const noiseMatch = classifyNoise(noiseConfig, {
        name,
        message: rawMessage,
        rawStack,
        route,
        framework,
      });
      const classification: Classification = noiseMatch ? 'noise' : 'actionable';
      const event: ErrorEvent = Object.freeze({
        id: globalThis.crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        service,
        environment,
        title: sanitize(context.title, 256),
        description: sanitize(context.description, 2400),
        severity: context.severity === 'critical' ? 'critical' : 'error',
        classification,
        noise: noiseMatch,
        statusCode: httpErrorStatus(context.statusCode)
          ?? httpErrorStatus(readErrorProperty(error, 'statusCode'))
          ?? httpErrorStatus(readErrorProperty(error, 'status')),
        name,
        errorCode: sanitize(readErrorProperty(error, 'code'), 60)
          ?? sanitize(readErrorProperty(error, 'digest'), 60),
        cause: includeMessage ? causeSummary(error) : undefined,
        message: includeMessage ? (rawMessage ?? 'Unknown error') : undefined,
        stack: frames || undefined,
        route,
        method: sanitize(context.method, 24),
        requestId: sanitize(context.requestId, 120),
        release: sanitize(context.release, 120),
        framework,
      });

      if (noiseMatch && noiseConfig?.onNoise) {
        await Promise.resolve().then(() => noiseConfig.onNoise!(event)).catch(() => {});
      }

      if (noiseMatch && noiseConfig?.mode === 'drop' && noiseMatch.confidence === 'high') {
        return {
          eventId: event.id,
          classification,
          noise: noiseMatch,
          dropped: true,
          deliveries: [],
        };
      }

      const targetTransports = noiseMatch && noiseTransports.length > 0 ? noiseTransports : transports;
      const controller = new AbortController();
      const deadlineAt = performance.now() + timeoutMs;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<DeliveryOutcome>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ status: 'failed', reason: 'timeout' });
        }, timeoutMs);
      });
      try {
        const deliveries = await Promise.all(targetTransports.map(async (transport) => {
          if (inFlight >= maxInFlight) {
            return { transport: transport.name, status: 'failed', reason: 'capacity' } as const;
          }
          inFlight++;
          const work = Promise.resolve()
            .then(() => transport.send(event, controller.signal, deadlineAt))
            .catch((): DeliveryOutcome => ({ status: 'failed', reason: 'transport' }))
            .finally(() => { inFlight--; });
          const outcome = await Promise.race([work, deadline]);
          return { ...outcome, transport: transport.name };
        }));
        return {
          eventId: event.id,
          classification,
          ...(noiseMatch ? { noise: noiseMatch } : {}),
          deliveries,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
