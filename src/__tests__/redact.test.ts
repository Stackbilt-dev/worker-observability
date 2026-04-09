import { describe, it, expect } from 'vitest';
import { Redactor, createRedactor, DEFAULT_REDACTION_PATTERNS } from '../redact';

describe('Redactor', () => {
  describe('default deny-list — HTTP credential headers', () => {
    const r = new Redactor();

    it('redacts Authorization header (any case)', () => {
      expect(r.redact({ authorization: 'Bearer abc' })).toEqual({ authorization: '[REDACTED]' });
      expect(r.redact({ Authorization: 'Bearer abc' })).toEqual({ Authorization: '[REDACTED]' });
      expect(r.redact({ AUTHORIZATION: 'Bearer abc' })).toEqual({ AUTHORIZATION: '[REDACTED]' });
    });

    it('redacts Cookie and Set-Cookie', () => {
      expect(r.redact({ cookie: 'session=xyz' })).toEqual({ cookie: '[REDACTED]' });
      expect(r.redact({ 'set-cookie': 'a=1' })).toEqual({ 'set-cookie': '[REDACTED]' });
    });

    it('redacts X-API-Key and X-Auth-Token variants', () => {
      expect(r.redact({ 'x-api-key': 'abc', 'x-auth-token': 'def' })).toEqual({
        'x-api-key': '[REDACTED]',
        'x-auth-token': '[REDACTED]',
      });
    });

    it('redacts Proxy-Authorization', () => {
      expect(r.redact({ 'proxy-authorization': 'Bearer x' })).toEqual({
        'proxy-authorization': '[REDACTED]',
      });
    });
  });

  describe('default deny-list — credential-bearing field names', () => {
    const r = new Redactor();

    it('redacts all *_token variants', () => {
      expect(r.redact({
        access_token: 'a',
        refresh_token: 'b',
        csrf_token: 'c',
        session_token: 'd',
        token: 'e',
      })).toEqual({
        access_token: '[REDACTED]',
        refresh_token: '[REDACTED]',
        csrf_token: '[REDACTED]',
        session_token: '[REDACTED]',
        token: '[REDACTED]',
      });
    });

    it('redacts *_secret variants', () => {
      expect(r.redact({ client_secret: 'a', webhook_secret: 'b', secret: 'c' })).toEqual({
        client_secret: '[REDACTED]',
        webhook_secret: '[REDACTED]',
        secret: '[REDACTED]',
      });
    });

    it('redacts password and passwd', () => {
      expect(r.redact({ password: 'hunter2', passwd: 'fallback', pwd: 'xx' })).toEqual({
        password: '[REDACTED]',
        passwd: '[REDACTED]',
        pwd: '[REDACTED]',
      });
    });

    it('redacts api_key / apiKey / api-key spelling variants', () => {
      expect(r.redact({ api_key: 'a', apiKey: 'b', 'api-key': 'c' })).toEqual({
        api_key: '[REDACTED]',
        apiKey: '[REDACTED]',
        'api-key': '[REDACTED]',
      });
    });

    it('redacts bearer, credential, private_key, signing_key', () => {
      expect(r.redact({
        bearer: 'x',
        credential: 'y',
        credentials: 'z',
        private_key: 'a',
        signing_key: 'b',
      })).toEqual({
        bearer: '[REDACTED]',
        credential: '[REDACTED]',
        credentials: '[REDACTED]',
        private_key: '[REDACTED]',
        signing_key: '[REDACTED]',
      });
    });

    it('redacts session identifiers (exact + id + token variants)', () => {
      expect(r.redact({
        session: 'a',
        session_id: 'b',
        sessionId: 'c',
        'session-id': 'd',
      })).toEqual({
        session: '[REDACTED]',
        session_id: '[REDACTED]',
        sessionId: '[REDACTED]',
        'session-id': '[REDACTED]',
      });
    });

    it('redacts auth (exact match only — does not redact `author`)', () => {
      expect(r.redact({ auth: 'a', author: 'alice' })).toEqual({
        auth: '[REDACTED]',
        author: 'alice',
      });
    });
  });

  describe('default deny-list — PII email fields', () => {
    const r = new Redactor();

    it('redacts exact email field', () => {
      expect(r.redact({ email: 'a@b.co' })).toEqual({ email: '[REDACTED]' });
    });

    it('redacts emailAddress / email_address / email-address', () => {
      expect(r.redact({
        emailAddress: 'a@b.co',
        email_address: 'c@d.co',
        'email-address': 'e@f.co',
      })).toEqual({
        emailAddress: '[REDACTED]',
        email_address: '[REDACTED]',
        'email-address': '[REDACTED]',
      });
    });

    it('does NOT redact email_verified (non-PII boolean)', () => {
      expect(r.redact({ email_verified: true })).toEqual({ email_verified: true });
    });

    it('does NOT redact email_template_id (non-PII reference)', () => {
      expect(r.redact({ email_template_id: 'tpl_123' })).toEqual({
        email_template_id: 'tpl_123',
      });
    });
  });

  describe('nested structures', () => {
    const r = new Redactor();

    it('recurses into nested objects', () => {
      expect(r.redact({
        request: { headers: { authorization: 'Bearer abc', 'user-agent': 'curl' } },
      })).toEqual({
        request: { headers: { authorization: '[REDACTED]', 'user-agent': 'curl' } },
      });
    });

    it('walks arrays of objects', () => {
      expect(r.redact({
        items: [
          { token: 'a', name: 'alice' },
          { token: 'b', name: 'bob' },
        ],
      })).toEqual({
        items: [
          { token: '[REDACTED]', name: 'alice' },
          { token: '[REDACTED]', name: 'bob' },
        ],
      });
    });

    it('walks nested arrays', () => {
      expect(r.redact({
        matrix: [[{ token: 'a' }], [{ token: 'b' }]],
      })).toEqual({
        matrix: [[{ token: '[REDACTED]' }], [{ token: '[REDACTED]' }]],
      });
    });

    it('preserves non-sensitive siblings in nested objects', () => {
      expect(r.redact({
        user: {
          id: 'u1',
          name: 'alice',
          credentials: { password: 'hunter2' },
          preferences: { theme: 'dark' },
        },
      })).toEqual({
        user: {
          id: 'u1',
          name: 'alice',
          credentials: '[REDACTED]', // 'credentials' itself matches
          preferences: { theme: 'dark' },
        },
      });
    });
  });

  describe('edge cases', () => {
    const r = new Redactor();

    it('passes through primitives unchanged', () => {
      expect(r.redact('hello')).toBe('hello');
      expect(r.redact(42)).toBe(42);
      expect(r.redact(true)).toBe(true);
      expect(r.redact(false)).toBe(false);
    });

    it('passes through null and undefined', () => {
      expect(r.redact(null)).toBe(null);
      expect(r.redact(undefined)).toBe(undefined);
    });

    it('preserves non-sensitive fields untouched (returns new object, same values)', () => {
      const input = { name: 'alice', age: 30, tags: ['admin', 'user'] };
      expect(r.redact(input)).toEqual(input);
    });

    it('preserves Error instances without traversing them', () => {
      const err = new Error('boom');
      const result = r.redact({ error: err }) as { error: Error };
      expect(result.error).toBe(err); // same reference — not cloned
      expect(result.error.message).toBe('boom');
    });

    it('preserves Date instances without traversing them', () => {
      const d = new Date('2026-01-01');
      const result = r.redact({ created: d }) as { created: Date };
      expect(result.created).toBe(d);
    });

    it('handles empty objects and arrays', () => {
      expect(r.redact({})).toEqual({});
      expect(r.redact([])).toEqual([]);
    });

    it('respects maxDepth (default 10) on deeply nested cycles', () => {
      // Build an 11-deep nest with a token at the bottom
      let nested: any = { token: 'deep' };
      for (let i = 0; i < 11; i++) nested = { next: nested };

      const result: any = r.redact(nested);
      // Walk down — the token at the bottom should NOT be redacted
      // because it's beyond maxDepth
      let current = result;
      for (let i = 0; i < 11; i++) current = current.next;
      expect(current.token).toBe('deep');
    });

    it('maxDepth is configurable', () => {
      const shallow = new Redactor({ maxDepth: 1 });
      // At depth 2, token should NOT be redacted
      expect(shallow.redact({ a: { token: 'x' } })).toEqual({ a: { token: 'x' } });
    });

    it('handles circular references without infinite loop (bounded by maxDepth)', () => {
      const circular: any = { name: 'root' };
      circular.self = circular;
      // Should not throw; maxDepth caps recursion
      expect(() => r.redact(circular)).not.toThrow();
    });
  });

  describe('configuration — enabled flag', () => {
    it('enabled:false disables all redaction (defaults off)', () => {
      const r = new Redactor({ enabled: false });
      expect(r.redact({ authorization: 'Bearer abc', password: 'hunter2' })).toEqual({
        authorization: 'Bearer abc',
        password: 'hunter2',
      });
    });

    it('enabled:true is the default', () => {
      const r = new Redactor();
      expect(r.redact({ password: 'x' })).toEqual({ password: '[REDACTED]' });
    });

    it('enabled:true explicit is equivalent to default', () => {
      const r = new Redactor({ enabled: true });
      expect(r.redact({ password: 'x' })).toEqual({ password: '[REDACTED]' });
    });
  });

  describe('configuration — custom patterns and fieldNames', () => {
    it('custom patterns extend the defaults', () => {
      const r = new Redactor({ patterns: [/^x-custom-secret$/i] });
      expect(r.redact({
        'x-custom-secret': 'a',
        authorization: 'b',
        name: 'alice',
      })).toEqual({
        'x-custom-secret': '[REDACTED]',
        authorization: '[REDACTED]',
        name: 'alice',
      });
    });

    it('useDefaults:false uses ONLY custom patterns', () => {
      const r = new Redactor({ useDefaults: false, patterns: [/^mine$/] });
      expect(r.redact({ mine: 'a', authorization: 'b' })).toEqual({
        mine: '[REDACTED]',
        authorization: 'b', // no longer redacted
      });
    });

    it('fieldNames: exact match, case-insensitive, regex-escaped', () => {
      const r = new Redactor({ fieldNames: ['X-Stripe-Signature'] });
      expect(r.redact({ 'x-stripe-signature': 'abc' })).toEqual({
        'x-stripe-signature': '[REDACTED]',
      });
    });

    it('fieldNames escapes regex metacharacters (literal dots)', () => {
      const r = new Redactor({ fieldNames: ['a.b.c'] });
      expect(r.redact({ 'a.b.c': 'literal', axbxc: 'false-match' })).toEqual({
        'a.b.c': '[REDACTED]',
        axbxc: 'false-match', // literal dot must not regex-match any char
      });
    });
  });

  describe('configuration — replacement string', () => {
    it('defaults to [REDACTED]', () => {
      const r = new Redactor();
      expect(r.redact({ token: 'x' })).toEqual({ token: '[REDACTED]' });
    });

    it('custom replacement string', () => {
      const r = new Redactor({ replacement: '***' });
      expect(r.redact({ token: 'x' })).toEqual({ token: '***' });
    });

    it('custom replacement can be an empty string', () => {
      const r = new Redactor({ replacement: '' });
      expect(r.redact({ token: 'x' })).toEqual({ token: '' });
    });
  });

  describe('isSensitive helper', () => {
    const r = new Redactor();

    it('returns true for credential field names', () => {
      expect(r.isSensitive('authorization')).toBe(true);
      expect(r.isSensitive('api_key')).toBe(true);
      expect(r.isSensitive('session_token')).toBe(true);
      expect(r.isSensitive('password')).toBe(true);
      expect(r.isSensitive('Cookie')).toBe(true); // case-insensitive
    });

    it('returns false for non-sensitive field names', () => {
      expect(r.isSensitive('name')).toBe(false);
      expect(r.isSensitive('id')).toBe(false);
      expect(r.isSensitive('email_verified')).toBe(false);
      expect(r.isSensitive('author')).toBe(false);
      expect(r.isSensitive('timestamp')).toBe(false);
    });
  });

  describe('factory — createRedactor', () => {
    it('equivalent to new Redactor()', () => {
      const a = createRedactor();
      const b = new Redactor();
      expect(a.redact({ token: 'x' })).toEqual(b.redact({ token: 'x' }));
    });

    it('accepts config', () => {
      const r = createRedactor({ replacement: '<<hidden>>' });
      expect(r.redact({ token: 'x' })).toEqual({ token: '<<hidden>>' });
    });
  });

  describe('DEFAULT_REDACTION_PATTERNS', () => {
    it('is a readonly array of RegExp', () => {
      expect(Array.isArray(DEFAULT_REDACTION_PATTERNS)).toBe(true);
      expect(DEFAULT_REDACTION_PATTERNS.length).toBeGreaterThan(10);
      for (const p of DEFAULT_REDACTION_PATTERNS) {
        expect(p).toBeInstanceOf(RegExp);
      }
    });
  });
});
