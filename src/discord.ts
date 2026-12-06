import type { DeliveryOutcome, ErrorEvent, Transport } from './tracker.js';

export interface DiscordWebhookOptions {
  webhookUrl: string;
  roleIds?: readonly string[];
  /** Include a reaction GIF based on the alert status. Default: true. */
  includeGif?: boolean;
  /** Optional fetch implementation for tests or custom networking. */
  fetch?: typeof globalThis.fetch;
}

const snowflake = /^[1-9]\d{16,19}$/;
const webhookPath = /^\/api\/(?:v\d+\/)?webhooks\/[1-9]\d{16,19}\/[A-Za-z0-9_-]+\/?$/;
const reactionGifs = {
  investigation: 'https://media.tenor.com/2MKDZLAlgF8AAAAM/cat-with-tongue-eat-it-up.gif',
  clientError: 'https://media.tenor.com/1d1TQC7aK2YAAAAM/cat-filter.gif',
  danger: 'https://media.tenor.com/qXtoQyONMSoAAAAM/ralph-wiggum-the-simpsons.gif',
};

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

function singleLine(value: string): string {
  return value.replace(/[\r\n\t\u2028\u2029]+/g, ' ');
}

function codeBlock(value: string): string {
  return `\`\`\`\n${value.replace(/\x60{3,}/g, (fence) => 'ˋ'.repeat(fence.length))}\n\`\`\``;
}

function appearance({ classification, severity, statusCode }: ErrorEvent) {
  if (classification === 'noise') {
    return {
      label: '🔇 Browser noise · Likely non-actionable',
      gif: undefined,
      color: 0x6c757d,
    };
  }
  if (severity === 'critical') {
    return {
      label: statusCode ? `🚨 Critical incident · HTTP ${statusCode}` : '🚨 Critical incident',
      gif: reactionGifs.danger,
      color: 0xe33232,
    };
  }
  if (statusCode !== undefined) {
    return statusCode >= 500
      ? { label: `⚠️ Server error · HTTP ${statusCode}`, gif: reactionGifs.danger, color: 0xe76f51 }
      : { label: `😬 Client error · HTTP ${statusCode}`, gif: reactionGifs.clientError, color: 0xe9c46a };
  }
  return { label: '🔎 Error · Needs investigation', gif: reactionGifs.investigation, color: 0xf0a13a };
}

function payload(event: ErrorEvent, roles: string[], includeGif: boolean) {
  const mentions = event.severity === 'critical' && event.classification !== 'noise' ? roles : [];
  const status = appearance(event);
  const error = [
    `**Type** ${text(singleLine(event.name))}`,
    event.errorCode && `**Code** ${text(singleLine(event.errorCode))}`,
    event.message && `**Message** ${text(singleLine(event.message.slice(0, 450)))}`,
    event.cause && `**Cause** ${text(singleLine(event.cause))}`,
  ].filter(Boolean).join('\n');
  const diagnostics: ReadonlyArray<readonly [string, string | undefined]> = [
    ['Event ID', event.id],
    ['Request ID', event.requestId],
    ['Route', event.route ? [event.method, event.route].filter(Boolean).join(' ') : undefined],
    ['Release', event.release],
    ['Reason', event.noise?.reason],
  ];
  const context: ReadonlyArray<readonly [string, string | undefined]> = [
    ['Service', event.service],
    ['Environment', event.environment],
    ['Severity', event.severity],
    ['Framework', event.framework],
    ['Method', event.route ? undefined : event.method],
  ];
  return {
    content: mentions.length ? mentions.map((id) => `<@&${id}>`).join(' ') : undefined,
    allowed_mentions: { parse: [], roles: mentions },
    embeds: [{
      title: text(event.title ?? event.name),
      description: [`**${status.label}**`, event.description && text(event.description)].filter(Boolean).join('\n\n'),
      color: status.color,
      thumbnail: includeGif && status.gif ? { url: status.gif } : undefined,
      timestamp: event.timestamp,
      fields: [
        { name: 'Error', inline: false, value: error },
        {
          name: 'Context',
          inline: false,
          value: context.flatMap(([name, value]) => value
            ? [`**${name}** ${text(singleLine(value)).replace(/[*_~|]/g, '\\$&')}`]
            : []).join('\n'),
        },
        {
          name: 'Diagnostics',
          inline: false,
          value: codeBlock(diagnostics.flatMap(([name, value]) => value
            ? [`${name}: ${singleLine(value)}`]
            : []).join('\n')),
        },
        ...(event.stack ? [{
          name: 'Stack trace',
          inline: false,
          value: codeBlock(text(event.stack.slice(0, 1000))),
        }] : []),
      ],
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
  const includeGif = options.includeGif ?? true;
  let rateLimitedUntil = 0;

  return {
    name: 'discord',
    async send(event, signal, deadline) {
      const body = JSON.stringify(payload(event, roles, includeGif));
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
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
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
