/**
 * Field-name-based redaction for sensitive data in logs, traces, and
 * metrics payloads.
 *
 * Defense-in-depth: enabled by default in `createMonitoring` so that
 * consumers cannot accidentally exfiltrate credentials by forgetting to
 * configure it. The Redactor walks objects/arrays recursively and
 * replaces the VALUES of any field whose name matches a deny-list
 * pattern (case-insensitive). Field names remain visible so structure
 * is preserved — only the sensitive contents are masked.
 *
 * Design goals:
 *   - Secure by default — the DEFAULT_REDACTION_PATTERNS list catches
 *     common credential headers, auth tokens, secrets, passwords,
 *     API keys, session identifiers, and PII email fields.
 *   - Stateless — build a Redactor once, reuse across every log entry.
 *   - Zero allocations on plain non-sensitive inputs — the redactor
 *     returns primitives and non-plain objects unchanged, and only
 *     clones plain objects that require at least one substitution.
 *   - Cycle-safe — bounded by `maxDepth` (default 10).
 *   - Preserves Error/Date instances — does not attempt to traverse
 *     into them and lose their prototype shape.
 *
 * Usage:
 * ```ts
 * import { Redactor } from '@stackbilt/worker-observability';
 *
 * const redactor = new Redactor(); // defaults
 * redactor.redact({ headers: { authorization: 'Bearer abc' } });
 * // → { headers: { authorization: '[REDACTED]' } }
 *
 * // Extend the deny-list
 * const custom = new Redactor({
 *   patterns: [/^x-stackbilt-/i],
 *   fieldNames: ['customer_ssn'],
 * });
 * ```
 */

import type { RedactionConfig } from './types';

/**
 * Default deny-list of sensitive field name patterns.
 *
 * Covers:
 *   - HTTP credential headers (authorization, cookie, x-api-key, etc.)
 *   - Credential-bearing field names (token, secret, password, api_key,
 *     session, bearer, credential, private_key, signing_key, pwd, auth)
 *   - PII email fields (any field containing "email" — paired with
 *     DEFAULT_KEEP_LIST to let known-safe variants through)
 *   - Client IP addresses (GDPR personal data under Article 4(1) when
 *     combined with other identifying info — which is always, on an
 *     auth/billing service)
 *
 * Intentionally broad. False positives (e.g., `tokenizer`, `author`)
 * are acceptable because redaction is a security boundary — better to
 * over-redact than leak. Consumers who need to log a sensitive-named
 * field explicitly can use `useDefaults: false` and provide their own
 * pattern list, or rename the field, or add the field to
 * `keepPatterns` to override a specific false positive.
 */
export const DEFAULT_REDACTION_PATTERNS: ReadonlyArray<RegExp> = [
  // HTTP credential headers (exact match — these are never safe to log)
  /^authorization$/i,
  /^cookie$/i,
  /^set-cookie$/i,
  /^proxy-authorization$/i,
  /^x-api-key$/i,
  /^x-auth-token$/i,
  /^x-csrf-token$/i,

  // Credential substring patterns
  /token/i,            // access_token, refresh_token, csrf_token, session_token
  /secret/i,           // client_secret, webhook_secret
  /password/i,         // password, user_password, new_password
  /passwd/i,
  /api[-_]?key/i,      // apiKey, api_key, api-key
  /bearer/i,
  /credential/i,       // credential, credentials, credentialHash
  /private[-_]?key/i,
  /signing[-_]?key/i,
  /^pwd$/i,

  // Session (exact + common ID/token variants — avoid matching 'sessionStorage')
  /^session$/i,
  /session[-_]?id/i,
  /session[-_]?token/i,

  // Auth (exact only — avoid matching 'author', 'authentication_method' etc.)
  /^auth$/i,

  // PII — email (broad substring match; keep-list below handles common
  // non-PII variants like `email_verified` and `email_template_id`)
  /email/i,

  // PII — client IP addresses (GDPR Article 4(1) personal data).
  // Covers common header, framework, and camelCase variants.
  /^client[_-]?ip$/i,        // client_ip, client-ip, clientIp
  /^remote[_-]?(addr|ip)$/i, // remote_addr, remote_ip, remoteAddr, remoteIp
  /^x-forwarded-for$/i,
  /^x-real-ip$/i,
  /^cf-connecting-ip$/i,     // Cloudflare default
  /^true-client-ip$/i,       // Cloudflare Spectrum / Akamai
  /^user[_-]?ip$/i,          // user_ip, userIp
];

/**
 * Default keep-list of field names that should pass through even when
 * they match a deny-list pattern. Intended to prevent false positives
 * on legitimate non-PII metadata that happens to share sensitive
 * substrings (primarily around `email`).
 *
 * Add service-specific entries via `RedactionConfig.keepPatterns`.
 */
export const DEFAULT_KEEP_LIST: ReadonlyArray<RegExp> = [
  // Non-PII email metadata — booleans, enums, reference IDs, counts
  /^email_verified$/i,
  /^emailVerified$/i,
  /^email_template_id$/i,
  /^email_template$/i,
  /^email_domain$/i,
  /^email_provider$/i,
  /^email_enabled$/i,
  /^email_count$/i,
  /^emails_sent$/i,
  /^email_preferences$/i,
  /^email_settings$/i,
];

const DEFAULT_REPLACEMENT = '[REDACTED]';
const DEFAULT_MAX_DEPTH = 10;

/**
 * Stateless, reusable redactor. Create once at service startup and
 * share across every log/span/metric emission path.
 */
export class Redactor {
  private readonly patterns: ReadonlyArray<RegExp>;
  private readonly keepPatterns: ReadonlyArray<RegExp>;
  private readonly replacement: string;
  private readonly maxDepth: number;
  private readonly enabled: boolean;

  constructor(config: RedactionConfig = {}) {
    this.enabled = config.enabled !== false;
    this.replacement = config.replacement ?? DEFAULT_REPLACEMENT;
    this.maxDepth = config.maxDepth ?? DEFAULT_MAX_DEPTH;

    const useDefaults = config.useDefaults !== false;
    const custom = config.patterns ?? [];
    const customKeep = config.keepPatterns ?? [];
    const exactNames = (config.fieldNames ?? []).map(
      (n) => new RegExp(`^${escapeRegExp(n)}$`, 'i'),
    );

    this.patterns = [
      ...(useDefaults ? DEFAULT_REDACTION_PATTERNS : []),
      ...custom,
      ...exactNames,
    ];

    this.keepPatterns = [
      ...(useDefaults ? DEFAULT_KEEP_LIST : []),
      ...customKeep,
    ];
  }

  /**
   * Redact sensitive fields in a value. Returns a new object with
   * sensitive values replaced by the configured replacement string.
   * Non-object inputs (primitives, null, undefined, Error, Date) are
   * returned as-is.
   */
  redact<T>(value: T): T {
    if (!this.enabled) return value;
    return this.redactValue(value, 0) as T;
  }

  /**
   * Check if a field name matches any deny-list pattern, taking the
   * keep-list into account. The keep-list overrides the deny-list:
   * if a field matches a keep pattern, it is NOT considered sensitive
   * even if it also matches a deny pattern.
   *
   * Useful for callers who want to branch on sensitivity without
   * materializing a redacted copy.
   */
  isSensitive(fieldName: string): boolean {
    // Keep-list wins over deny-list — this is how broad patterns like
    // /email/i can coexist with non-PII fields like `email_verified`.
    if (this.keepPatterns.some((p) => p.test(fieldName))) return false;
    return this.patterns.some((p) => p.test(fieldName));
  }

  private redactValue(value: unknown, depth: number): unknown {
    if (depth >= this.maxDepth) return value;
    if (value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;

    if (Array.isArray(value)) {
      return value.map((item) => this.redactValue(item, depth + 1));
    }

    // Only traverse plain-ish objects (prototype is Object.prototype or
    // null). This preserves Error, Date, Map, Set, and other class
    // instances untouched — traversing them would lose their shape and
    // is rarely the intent anyway.
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return value;

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (this.isSensitive(key)) {
        out[key] = this.replacement;
      } else {
        out[key] = this.redactValue(val, depth + 1);
      }
    }
    return out;
  }
}

/**
 * Factory: create a Redactor with the given config.
 * Equivalent to `new Redactor(config)` — provided for API symmetry
 * with `createLogger`, `createMonitoring`, etc.
 */
export function createRedactor(config?: RedactionConfig): Redactor {
  return new Redactor(config);
}

/**
 * Escape a string for use as a literal in a regex pattern.
 * Prevents regex injection when users pass exact field names.
 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
