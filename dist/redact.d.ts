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
export declare const DEFAULT_REDACTION_PATTERNS: ReadonlyArray<RegExp>;
/**
 * Default keep-list of field names that should pass through even when
 * they match a deny-list pattern. Intended to prevent false positives
 * on legitimate non-PII metadata that happens to share sensitive
 * substrings (primarily around `email`).
 *
 * Add service-specific entries via `RedactionConfig.keepPatterns`.
 */
export declare const DEFAULT_KEEP_LIST: ReadonlyArray<RegExp>;
/**
 * Stateless, reusable redactor. Create once at service startup and
 * share across every log/span/metric emission path.
 */
export declare class Redactor {
    private readonly patterns;
    private readonly keepPatterns;
    private readonly replacement;
    private readonly maxDepth;
    private readonly enabled;
    constructor(config?: RedactionConfig);
    /**
     * Redact sensitive fields in a value. Returns a new object with
     * sensitive values replaced by the configured replacement string.
     * Non-object inputs (primitives, null, undefined, Error, Date) are
     * returned as-is.
     */
    redact<T>(value: T): T;
    /**
     * Check if a field name matches any deny-list pattern, taking the
     * keep-list into account. The keep-list overrides the deny-list:
     * if a field matches a keep pattern, it is NOT considered sensitive
     * even if it also matches a deny pattern.
     *
     * Useful for callers who want to branch on sensitivity without
     * materializing a redacted copy.
     */
    isSensitive(fieldName: string): boolean;
    private redactValue;
}
/**
 * Factory: create a Redactor with the given config.
 * Equivalent to `new Redactor(config)` — provided for API symmetry
 * with `createLogger`, `createMonitoring`, etc.
 */
export declare function createRedactor(config?: RedactionConfig): Redactor;
//# sourceMappingURL=redact.d.ts.map