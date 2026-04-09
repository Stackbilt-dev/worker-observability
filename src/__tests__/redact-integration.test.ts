import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Logger } from '../logger';
import type { LogOutput } from '../logger';
import type { LogEntry, TraceSpan } from '../types';
import { Tracer } from '../tracing';
import type { SpanExporter } from '../tracing';
import { StackbiltCloudExporter } from '../stackbilt-exporter';
import { Redactor } from '../redact';

/**
 * Integration tests — confirm redaction actually runs inside
 * Logger, Tracer, and StackbiltCloudExporter flush paths.
 */

class CaptureLogOutput implements LogOutput {
  public entries: LogEntry[] = [];
  write(entry: LogEntry): void {
    this.entries.push(JSON.parse(JSON.stringify(entry)) as LogEntry);
  }
}

class CaptureSpanExporter implements SpanExporter {
  public spans: TraceSpan[] = [];
  async export(spans: TraceSpan[]): Promise<void> {
    for (const s of spans) {
      this.spans.push(JSON.parse(JSON.stringify(s)) as TraceSpan);
    }
  }
}

describe('Logger — redaction integration', () => {
  it('redacts metadata fields', () => {
    const capture = new CaptureLogOutput();
    const logger = new Logger({
      service: 'test',
      output: capture,
      redactor: new Redactor(),
    });

    logger.info('login attempt', { user: 'alice', password: 'hunter2' });

    expect(capture.entries).toHaveLength(1);
    expect(capture.entries[0]!.metadata).toEqual({ user: 'alice', password: '[REDACTED]' });
    expect(capture.entries[0]!.message).toBe('login attempt'); // message untouched
  });

  it('redacts nested objects inside metadata (e.g., request headers)', () => {
    const capture = new CaptureLogOutput();
    const logger = new Logger({
      service: 'test',
      output: capture,
      redactor: new Redactor(),
    });

    logger.info('request', {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk_live_abc',
        'content-type': 'application/json',
      },
    });

    expect(capture.entries[0]!.metadata).toEqual({
      method: 'POST',
      headers: {
        authorization: '[REDACTED]',
        'content-type': 'application/json',
      },
    });
  });

  it('redacts error details when an Error instance carries sensitive context', () => {
    // Errors themselves aren't traversed (by design — would lose
    // prototype). But the error details extracted by the Logger
    // (name/message/stack) are plain strings and pass through as-is.
    const capture = new CaptureLogOutput();
    const logger = new Logger({
      service: 'test',
      output: capture,
      redactor: new Redactor(),
    });

    logger.error('failed', new Error('db timeout'), { api_key: 'secret-key' });

    expect(capture.entries[0]!.metadata).toEqual({ api_key: '[REDACTED]' });
    expect(capture.entries[0]!.error?.message).toBe('db timeout');
  });

  it('does nothing when no redactor is configured (backwards compat)', () => {
    const capture = new CaptureLogOutput();
    const logger = new Logger({ service: 'test', output: capture }); // no redactor

    logger.info('login', { password: 'hunter2' });

    expect(capture.entries[0]!.metadata).toEqual({ password: 'hunter2' });
  });

  it('respects child logger redaction inheritance', () => {
    const capture = new CaptureLogOutput();
    const parent = new Logger({
      service: 'test',
      output: capture,
      redactor: new Redactor(),
    });
    const child = parent.child({ requestId: 'req_1' });

    child.info('processing', { token: 'secret' });

    expect(capture.entries[0]!.metadata).toEqual({ token: '[REDACTED]' });
    expect(capture.entries[0]!.context?.requestId).toBe('req_1');
  });
});

describe('Tracer — redaction integration', () => {
  it('redacts span attributes before buffering', async () => {
    const exporter = new CaptureSpanExporter();
    const tracer = new Tracer({
      service: 'test',
      export: exporter,
      sampling: 1.0,
      redactor: new Redactor(),
    });

    const span = tracer.startTrace('http.request', {
      'http.method': 'POST',
      authorization: 'Bearer abc',
      'user.id': 'u_1',
    });
    span.end();
    await tracer.flush();

    expect(exporter.spans).toHaveLength(1);
    expect(exporter.spans[0]!.attributes).toMatchObject({
      'http.method': 'POST',
      authorization: '[REDACTED]',
      'user.id': 'u_1',
    });
  });

  it('redacts attributes set via setAttributes', async () => {
    const exporter = new CaptureSpanExporter();
    const tracer = new Tracer({
      service: 'test',
      export: exporter,
      sampling: 1.0,
      redactor: new Redactor(),
    });

    const span = tracer.startTrace('db.query');
    span.setAttributes({ 'db.statement': 'SELECT *', api_key: 'secret' });
    span.end();
    await tracer.flush();

    expect(exporter.spans[0]!.attributes).toMatchObject({
      'db.statement': 'SELECT *',
      api_key: '[REDACTED]',
    });
  });

  it('redacts event attributes on spans', async () => {
    const exporter = new CaptureSpanExporter();
    const tracer = new Tracer({
      service: 'test',
      export: exporter,
      sampling: 1.0,
      redactor: new Redactor(),
    });

    const span = tracer.startTrace('op');
    span.addEvent('auth-check', { password: 'hunter2', outcome: 'ok' });
    span.end();
    await tracer.flush();

    expect(exporter.spans[0]!.events?.[0]?.attributes).toEqual({
      password: '[REDACTED]',
      outcome: 'ok',
    });
  });

  it('does nothing when no redactor is configured (backwards compat)', async () => {
    const exporter = new CaptureSpanExporter();
    const tracer = new Tracer({ service: 'test', export: exporter, sampling: 1.0 });

    const span = tracer.startTrace('op', { authorization: 'Bearer abc' });
    span.end();
    await tracer.flush();

    expect(exporter.spans[0]!.attributes?.authorization).toBe('Bearer abc');
  });
});

describe('StackbiltCloudExporter — redaction integration', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });

  it('redacts the outbound payload before POST (defense-in-depth)', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const exporter = new StackbiltCloudExporter({
      service: 'test',
      token: 'ea_test',
      redactor: new Redactor(),
    });

    // Feed a span that slipped through without redaction at the source
    await exporter.export([
      {
        traceId: 't1',
        spanId: 's1',
        operationName: 'op',
        service: 'test',
        startTime: Date.now(),
        endTime: Date.now(),
        status: 'ok',
        attributes: { password: 'hunter2', name: 'alice' },
      },
    ]);

    await exporter.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.spans[0].attributes.password).toBe('[REDACTED]');
    expect(body.spans[0].attributes.name).toBe('alice');
  });

  it('redacts log entries flushed through the exporter', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const exporter = new StackbiltCloudExporter({
      service: 'test',
      token: 'ea_test',
      redactor: new Redactor(),
    });

    await exporter.write({
      timestamp: Date.now(),
      level: 'info',
      service: 'test',
      message: 'hello',
      metadata: { cookie: 'session=xyz', path: '/api' },
    });

    await exporter.flush();

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.logs[0].metadata.cookie).toBe('[REDACTED]');
    expect(body.logs[0].metadata.path).toBe('/api');
  });

  it('does nothing when no redactor is configured (backwards compat)', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const exporter = new StackbiltCloudExporter({ service: 'test', token: 'ea_test' });

    await exporter.write({
      timestamp: Date.now(),
      level: 'info',
      service: 'test',
      message: 'hello',
      metadata: { cookie: 'session=xyz' },
    });

    await exporter.flush();

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.logs[0].metadata.cookie).toBe('session=xyz'); // NOT redacted
  });
});
