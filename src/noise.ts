import type { ErrorEvent } from './tracker.js';

export type Classification = 'actionable' | 'noise';
export type NoiseMode = 'label' | 'drop';
export type NoiseConfidence = 'high' | 'low';

export interface NoiseMatch {
  readonly rule: string;
  readonly confidence: NoiseConfidence;
  readonly reason: string;
}

export interface NoiseRuleInput {
  readonly name: string;
  readonly message?: string;
  readonly stack?: string;
  readonly route?: string;
  readonly framework?: string;
  readonly hasStack: boolean;
  readonly hasFirstPartyFrame: boolean;
}

export interface NoiseRule {
  readonly name: string;
  test(input: NoiseRuleInput): boolean;
}

export interface NoiseOptions {
  /** 'label' (default): deliver with a noise label; 'drop': skip transports for high-confidence noise. */
  mode?: NoiseMode;
  /** Rules evaluated in order. Defaults to defaultNoiseRules. */
  rules?: readonly NoiseRule[];
  /** Optional first-party hostnames or origins (e.g. 'pos.example.com' or 'https://pos.example.com'). */
  firstPartyHosts?: readonly string[];
  /** Optional callback invoked whenever an event is classified as noise (even when dropped). */
  onNoise?: (event: ErrorEvent) => void | Promise<void>;
}

const v8FramePattern = /^\s*at\s+/;
const webkitFramePattern = /^\s*[^:\r\n]*@(?:(?:[a-z][a-z0-9+.-]*:\/\/\S+)|(?:\/[^\s:]+:\d+)|(?:debugger eval code:\d+)|(?:eval code)|(?:\[native code\])|\s*$)/i;
const urlPattern = /\b(?:https?|file|[a-z][a-z0-9+.-]*-extension|webkit-masked-url):\/\/[^\s)'"`<>]+/gi;
const localPathFramePattern = /(?:^|[\s(@])(?:\/[^\s:)]+|[A-Za-z]:\\[^\s:)]+):\d+/;
const extensionSchemePattern = /(?:chrome|moz|safari-web)-extension:\/\//i;
const walletMessagePattern = /\bwindow\.(?:ethereum|solana)\b|\bethereum\.selectedAddress\b/i;

export function extractStackFrames(stack: string | undefined): string[] {
  if (!stack) return [];
  return stack
    .split(/\r?\n/)
    .filter((line) => v8FramePattern.test(line) || webkitFramePattern.test(line));
}

export function normalizeFirstPartyHosts(hosts: readonly string[] | undefined): ReadonlySet<string> | undefined {
  if (!hosts || hosts.length === 0) return undefined;
  const normalized = new Set<string>();
  for (const entry of hosts) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().toLowerCase();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
      if (url.hostname) normalized.add(url.hostname);
    } catch {
      // Ignore malformed host entries.
    }
  }
  return normalized.size > 0 ? normalized : undefined;
}

export function hasFirstPartyFrame(
  frames: readonly string[],
  firstPartyHosts?: ReadonlySet<string>,
): boolean {
  for (const frame of frames) {
    const urls = frame.match(urlPattern) ?? [];
    for (const rawUrl of urls) {
      let parsed: URL;
      try {
        parsed = new URL(rawUrl.replace(/:\d+(?::\d+)?$/, ''));
      } catch {
        continue;
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (!firstPartyHosts) return true;
        if (firstPartyHosts.has(parsed.hostname.toLowerCase())) return true;
      } else if (parsed.protocol === 'file:' && !firstPartyHosts) {
        return true;
      }
    }
    if (!firstPartyHosts && urls.length === 0 && !extensionSchemePattern.test(frame) && localPathFramePattern.test(frame)) {
      return true;
    }
  }
  return false;
}

export const defaultNoiseRules: readonly NoiseRule[] = Object.freeze([
  {
    name: 'wallet-injection',
    test: (input) => Boolean(input.message && walletMessagePattern.test(input.message)) && !input.hasFirstPartyFrame,
  },
  {
    name: 'extension-script',
    test: (input) => Boolean(input.stack && extensionSchemePattern.test(input.stack)) && !input.hasFirstPartyFrame,
  },
]);

export interface CompiledNoiseConfig {
  readonly mode: NoiseMode;
  readonly rules: readonly NoiseRule[];
  readonly firstPartyHosts?: ReadonlySet<string>;
  readonly onNoise?: (event: ErrorEvent) => void | Promise<void>;
}

export function compileNoiseOptions(options: NoiseOptions | false | undefined): CompiledNoiseConfig | undefined {
  if (options === false) return undefined;
  const mode = options?.mode ?? 'label';
  if (mode !== 'label' && mode !== 'drop') {
    throw new TypeError('noise.mode must be "label" or "drop"');
  }
  const rules = options?.rules ? [...options.rules] : defaultNoiseRules;
  return {
    mode,
    rules,
    firstPartyHosts: normalizeFirstPartyHosts(options?.firstPartyHosts),
    onNoise: options?.onNoise,
  };
}

export function classifyNoise(
  config: CompiledNoiseConfig | undefined,
  data: {
    readonly name: string;
    readonly message?: string;
    readonly rawStack?: string;
    readonly route?: string;
    readonly framework?: string;
  },
): NoiseMatch | undefined {
  if (!config || config.rules.length === 0) return undefined;
  const frames = extractStackFrames(data.rawStack);
  const hasStack = frames.length > 0;
  const firstParty = hasStack && hasFirstPartyFrame(frames, config.firstPartyHosts);
  const input: NoiseRuleInput = Object.freeze({
    name: data.name,
    message: data.message,
    stack: hasStack ? frames.join('\n') : undefined,
    route: data.route,
    framework: data.framework,
    hasStack,
    hasFirstPartyFrame: firstParty,
  });

  for (const rule of config.rules) {
    let matched = false;
    try {
      matched = rule.test(input) === true;
    } catch {
      // Custom rules must never crash error capturing.
      matched = false;
    }
    if (matched) {
      const confidence: NoiseConfidence = hasStack ? 'high' : 'low';
      const detail = hasStack ? 'no first-party frames' : 'no stack trace; confidence=low';
      return Object.freeze({
        rule: rule.name,
        confidence,
        reason: `matched rule "${rule.name}" (${detail})`,
      });
    }
  }
  return undefined;
}
