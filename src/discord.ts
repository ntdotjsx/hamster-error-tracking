import type { DeliveryOutcome, ErrorEvent, Transport } from './tracker.js';

export interface DiscordWebhookOptions {
  webhookUrl: string;
  roleIds?: readonly string[];
  /** Optional fetch implementation for tests or custom networking. */
  fetch?: typeof globalThis.fetch;
}

const snowflake = /^[1-9]\d{16,19}$/;
const webhookPath = /^\/api\/(?:v\d+\/)?webhooks\/[1-9]\d{16,19}\/[A-Za-z0-9_-]+\/?$/;

function discordUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new TypeError('Invalid Discord webhook URL');
  }
  const threadId = url.searchParams.get('thread_id');
  if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || url.port
    || url.username || url.password || url.hash || !webhookPath.test(url.pathname)
    || (threadId !== null && !snowflake.test(threadId))) {
    throw new TypeError('Invalid Discord webhook URL');
  }
  url.search = '';
  if (threadId) url.searchParams.set('thread_id', threadId);
  url.searchParams.set('wait', 'true');
  return url.href;
}

function text(value: string): string {
  // Neutralize markup without expanding Discord's field and embed lengths.
  return value.replace(/[\x60<>]/g, (character) => ({ '`': 'ˋ', '<': '‹', '>': '›' })[character] ?? character);
}

function payload(event: ErrorEvent, roles: string[]) {
  const mentions = event.severity === 'critical' ? roles : [];
  const summary = event.description ?? event.message;
  const fields = [
    { name: 'Service', value: event.service, inline: true },
    { name: 'Environment', value: event.environment, inline: true },
    { name: 'Severity', value: event.severity, inline: true },
    { name: 'Event ID', value: event.id, inline: true },
  ];
  const contextFields: ReadonlyArray<readonly [string, string | undefined]> = [
    ['Route', event.route], ['Method', event.method], ['Request ID', event.requestId],
    ['Release', event.release], ['Framework', event.framework],
  ];
  for (const [name, value] of contextFields) {
    if (value) fields.push({ name, value, inline: true });
  }
  return {
    content: mentions.length ? mentions.map((id) => `<@&${id}>`).join(' ') : undefined,
    allowed_mentions: { parse: [], roles: mentions },
    embeds: [{
      title: text(event.title ?? event.name),
      description: [summary && text(summary), event.stack && `\`\`\`\n${text(event.stack)}\n\`\`\``]
        .filter(Boolean).join('\n\n') || undefined,
      color: event.severity === 'critical' ? 0xe33232 : 0xf0a13a,
      timestamp: event.timestamp,
      fields: fields.map((field) => ({ ...field, value: text(field.value) })),
    }],
  };
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => {});
}

function delayMs(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) return undefined;
  const milliseconds = Number(value) * 1000;
  return Number.isFinite(milliseconds) && milliseconds >= 0 ? Math.ceil(milliseconds) : undefined;
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (milliseconds <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export function discordWebhook(options: DiscordWebhookOptions): Transport {
  const url = discordUrl(options.webhookUrl);
  const roles = [...new Set(options.roleIds)];
  if (roles.length > 10 || roles.some((id) => typeof id !== 'string' || !snowflake.test(id))) {
    throw new TypeError('Configure up to 10 valid Discord role IDs');
  }
  const sendRequest = options.fetch ?? globalThis.fetch;
  let rateLimitedUntil = 0;

  return {
    name: 'discord',
    async send(event, signal, deadline) {
      const body = JSON.stringify(payload(event, roles));
      let attempts = 0;
      while (true) {
        const now = performance.now();
        if (signal.aborted || now >= deadline) return { status: 'failed', reason: 'timeout' };
        if (rateLimitedUntil > now) {
          if (rateLimitedUntil >= deadline) return { status: 'failed', reason: 'rate_limit', statusCode: 429 };
          await sleep(Math.ceil(rateLimitedUntil - now), signal);
          // Another sender may have extended the rate limit in the meantime.
          continue;
        }

        let response: Response;
        attempts++;
        try {
          response = await sendRequest(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            redirect: 'error',
            body,
            signal,
          });
        } catch {
          return { status: 'failed', reason: signal.aborted ? 'timeout' : 'network' };
        }
        if (response.status === 429) {
          let wait = delayMs(response.headers.get('Retry-After'));
          if (wait === undefined) {
            try {
              wait = delayMs((await response.json())?.retry_after);
            } catch {
              // Without valid guidance, fail without a retry.
            }
          } else {
            discard(response);
          }
          if (wait !== undefined) {
            rateLimitedUntil = Math.max(rateLimitedUntil, performance.now() + wait);
            if (attempts === 1 && rateLimitedUntil < deadline) continue;
          }
          return { status: 'failed', reason: 'rate_limit', statusCode: 429 };
        }

        discard(response);
        if (response.ok) return { status: 'delivered' };
        const failure: DeliveryOutcome = { status: 'failed', reason: 'http', statusCode: response.status };
        if (attempts > 1 || ![500, 502, 503, 504].includes(response.status) || performance.now() + 150 >= deadline) {
          return failure;
        }
        await sleep(150, signal);
      }
    },
  };
}
