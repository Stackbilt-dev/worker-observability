/**
 * Distributed tracing utilities
 */

// AsyncLocalStorage comes from node:async_hooks. Cloudflare Workers expose
// it when the `nodejs_als` (or `nodejs_compat`) compat flag is set. We
// import through a narrow ambient declaration instead of pulling @types/node
// into the library — keeps the lib dep-free.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — node module types are not part of workers-types
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  TraceSpan,
  SpanStatus,
  SpanEvent,
  SpanLink
} from './types';
import type { Redactor } from './redact';

// ── Active-span context (AsyncLocalStorage) ────────────────────────────────
// Lets deep code create child spans without threading a parent through every
// function signature. Requires the `nodejs_als` (or `nodejs_compat`) compat
// flag in wrangler.toml — when the flag is off, ALS silently returns
// undefined and getActiveSpan() degrades to a no-op. See worker-observability#4.

let activeSpanStorage: AsyncLocalStorage<Span> | null = null;
try {
  activeSpanStorage = new AsyncLocalStorage<Span>();
} catch {
  // Runtime without async_hooks — ALS features are no-ops.
  activeSpanStorage = null;
}

/**
 * Get the Span associated with the currently-running request, if any.
 * Returns undefined outside a `runWithSpan` scope, or when the Workers
 * runtime doesn't support AsyncLocalStorage. Safe to call anywhere.
 */
export function getActiveSpan(): Span | undefined {
  return activeSpanStorage?.getStore();
}

export interface TracerOptions {
  service: string;
  export?: SpanExporter;
  sampling?: number; // 0-1, percentage to sample
  /**
   * Optional Redactor applied to every recorded span's attributes and
   * events before they reach the exporter. Typically passed in via
   * `createMonitoring({ redaction })` so that a single Redactor
   * instance is shared across Logger, Tracer, and the exporter.
   */
  redactor?: Redactor;
}

export interface SpanExporter {
  export(spans: TraceSpan[]): Promise<void>;
}

export interface SpanContext {
  traceId: string;
  spanId: string;
  traceFlags?: number;
  traceState?: string;
}

export class CloudflareTraceExporter implements SpanExporter {
  constructor(
    private analyticsEngine: AnalyticsEngineDataset,
    private dataset: string = 'traces'
  ) {}

  async export(spans: TraceSpan[]): Promise<void> {
    const promises = spans.map(span => {
      const indexes = [span.service, span.operationName];
      const blobs = [JSON.stringify(span)];
      const doubles = [span.startTime, span.duration || 0];

      return this.analyticsEngine.writeDataPoint({ indexes, blobs, doubles });
    });

    await Promise.all(promises);
  }
}

export class ConsoleTraceExporter implements SpanExporter {
  async export(spans: TraceSpan[]): Promise<void> {
    console.log('[TRACES]', JSON.stringify(spans, null, 2));
  }
}

export class Span {
  private events: SpanEvent[] = [];
  private links: SpanLink[] = [];
  private attributes: Record<string, any> = {};
  private endTime?: number;
  private status: SpanStatus = 'ok';

  constructor(
    private span: Omit<TraceSpan, 'duration' | 'status' | 'events' | 'links'>,
    private tracer: Tracer
  ) {}

  /**
   * Set span attributes
   */
  setAttributes(attributes: Record<string, any>): this {
    Object.assign(this.attributes, attributes);
    return this;
  }

  /**
   * Add an event to the span
   */
  addEvent(name: string, attributes?: Record<string, any>): this {
    this.events.push({
      name,
      timestamp: Date.now(),
      attributes
    });
    return this;
  }

  /**
   * Add a link to another span
   */
  addLink(context: SpanContext, attributes?: Record<string, any>): this {
    this.links.push({
      traceId: context.traceId,
      spanId: context.spanId,
      attributes
    });
    return this;
  }

  /**
   * Set the span status
   */
  setStatus(status: SpanStatus, message?: string): this {
    this.status = status;
    if (message) {
      this.setAttributes({ statusMessage: message });
    }
    return this;
  }

  /**
   * Record an error
   */
  recordError(error: Error): this {
    this.setStatus('error');
    this.addEvent('error', {
      'error.type': error.name,
      'error.message': error.message,
      'error.stack': error.stack
    });
    return this;
  }

  /**
   * End the span
   */
  end(): void {
    if (this.endTime) return; // Already ended

    this.endTime = Date.now();
    const duration = this.endTime - this.span.startTime;

    const completeSpan: TraceSpan = {
      ...this.span,
      endTime: this.endTime,
      duration,
      status: this.status,
      attributes: { ...this.span.attributes, ...this.attributes },
      events: this.events.length > 0 ? this.events : undefined,
      links: this.links.length > 0 ? this.links : undefined
    };

    this.tracer.recordSpan(completeSpan);
  }

  /**
   * Get span context for propagation
   */
  getContext(): SpanContext {
    return {
      traceId: this.span.traceId,
      spanId: this.span.spanId
    };
  }

  /**
   * Start a child span on the same tracer. The child inherits this span's
   * trace context as its parent. This is the ergonomic shortcut that saves
   * writing `tracer.startSpan(name, { parent: rootSpan.getContext() })` at
   * every call site. See worker-observability#3.
   */
  startChild(name: string, attributes?: Record<string, any>): Span {
    return this.tracer.startSpan(name, {
      parent: this.getContext(),
      attributes,
    });
  }
}

export class Tracer {
  private buffer: TraceSpan[] = [];
  private activeSpans: Map<string, Span> = new Map();
  private redactor: Redactor | null;

  constructor(private options: TracerOptions) {
    this.redactor = options.redactor ?? null;
  }

  /**
   * Start a new trace
   */
  startTrace(operationName: string, attributes?: Record<string, any>): Span {
    const traceId = this.generateTraceId();
    const spanId = this.generateSpanId();

    return this.startSpan(operationName, {
      traceId,
      spanId,
      attributes
    });
  }

  /**
   * Start a new span
   */
  startSpan(
    operationName: string,
    options?: {
      parent?: SpanContext;
      traceId?: string;
      spanId?: string;
      attributes?: Record<string, any>;
    }
  ): Span {
    // Check sampling
    if (this.options.sampling !== undefined) {
      const sample = Math.random();
      if (sample > this.options.sampling) {
        // Return a no-op span
        return new NoOpSpan();
      }
    }

    const traceId = options?.traceId || options?.parent?.traceId || this.generateTraceId();
    const spanId = options?.spanId || this.generateSpanId();
    const parentSpanId = options?.parent?.spanId;

    const span = new Span(
      {
        traceId,
        spanId,
        parentSpanId,
        operationName,
        service: this.options.service,
        startTime: Date.now(),
        attributes: options?.attributes
      },
      this
    );

    this.activeSpans.set(spanId, span);
    return span;
  }

  /**
   * Record a completed span
   */
  recordSpan(span: TraceSpan): void {
    // Redact span attributes and event attributes before buffering.
    // Applying here (rather than at export time) means spans held in
    // the buffer are already safe, which limits PII exposure if the
    // buffer is inspected via ctx.waitUntil or a debug endpoint.
    const safe = this.redactor ? this.redactor.redact(span) : span;
    this.buffer.push(safe);
    this.activeSpans.delete(span.spanId);

    // Export if buffer is getting large
    if (this.buffer.length >= 100) {
      this.flush().catch(console.error);
    }
  }

  /**
   * Flush buffered spans
   */
  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;

    const spans = [...this.buffer];
    this.buffer = [];

    if (this.options.export) {
      try {
        await this.options.export.export(spans);
      } catch (error) {
        console.error('Failed to export traces:', error);
        // Re-add spans to buffer on failure
        this.buffer.unshift(...spans);
      }
    }
  }

  /**
   * Extract span context from headers
   */
  extract(headers: Headers): SpanContext | null {
    const traceParent = headers.get('traceparent');
    if (!traceParent) return null;

    // Parse W3C Trace Context format
    // 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
    const parts = traceParent.split('-');
    if (parts.length !== 4) return null;

    return {
      traceId: parts[1],
      spanId: parts[2],
      traceFlags: parseInt(parts[3], 16)
    };
  }

  /**
   * Inject span context into headers
   */
  inject(context: SpanContext, headers: Headers): void {
    // W3C Trace Context format
    const traceParent = `00-${context.traceId}-${context.spanId}-${(context.traceFlags || 0).toString(16).padStart(2, '0')}`;
    headers.set('traceparent', traceParent);

    if (context.traceState) {
      headers.set('tracestate', context.traceState);
    }
  }

  /**
   * Run a function with the given span as the "active span" for
   * AsyncLocalStorage-based context. Calls to getActiveSpan() inside `fn`
   * (or async work it starts) will return this span. Falls through as an
   * identity wrapper when ALS is unavailable.
   */
  runWithSpan<T>(span: Span, fn: () => T): T {
    if (!activeSpanStorage) return fn();
    return activeSpanStorage.run(span, fn);
  }

  private generateTraceId(): string {
    return crypto.randomUUID().replace(/-/g, '');
  }

  private generateSpanId(): string {
    return crypto.randomUUID().replace(/-/g, '').substring(0, 16);
  }
}

// No-op span for when sampling excludes a trace
class NoOpSpan extends Span {
  constructor() {
    super({
      traceId: '',
      spanId: '',
      operationName: '',
      service: '',
      startTime: 0
    }, null as any);
  }

  setAttributes(): this { return this; }
  addEvent(): this { return this; }
  addLink(): this { return this; }
  setStatus(): this { return this; }
  recordError(): this { return this; }
  end(): void {}
  getContext(): SpanContext {
    return { traceId: '', spanId: '' };
  }
  startChild(): Span {
    return this;
  }
}

// Tracing middleware
export function tracingMiddleware(tracer: Tracer) {
  return async (c: any, next: () => Promise<void>) => {
    // Extract parent context from headers
    const parentContext = tracer.extract(c.req.raw.headers);

    // Start span
    const span = tracer.startSpan(`${c.req.method} ${c.req.path}`, {
      parent: parentContext || undefined,
      attributes: {
        'http.method': c.req.method,
        'http.url': c.req.url,
        'http.target': c.req.path,
        'http.host': c.req.header('host'),
        'http.scheme': new URL(c.req.url).protocol.replace(':', ''),
        'http.user_agent': c.req.header('user-agent')
      }
    });

    // Inject context for downstream services
    const spanContext = span.getContext();
    tracer.inject(spanContext, c.req.raw.headers);

    // Store span in context for use in handlers
    c.set('span', span);
    c.set('traceId', spanContext.traceId);

    try {
      await next();

      span.setAttributes({
        'http.status_code': c.res.status,
        'http.response_content_length': c.res.headers.get('content-length')
      });

      if (c.res.status >= 400) {
        span.setStatus('error');
      }
    } catch (error) {
      span.recordError(error as Error);
      throw error;
    } finally {
      span.end();
    }
  };
}

// ── Hono-aware tracing helper ──────────────────────────────────────────────
// Batteries-included middleware that centralizes the root-span/child-span
// lifecycle pattern every dogfood worker was rewriting. See #3.

/**
 * Monitoring bundle shape accepted by honoTracing — only the pieces we
 * need. Keeps the helper decoupled from the full createMonitoring surface.
 */
export interface HonoTracingMonitoring {
  tracer?: Tracer;
  metrics?: { flush(): Promise<void> };
}

export interface HonoTracingOptions {
  /**
   * Return true to skip tracing for a request (e.g. health checks, static
   * assets). Defaults to tracing everything.
   */
  skip?: (c: any) => boolean;

  /**
   * Extra attributes to attach to the root span. Called once per request
   * with the Hono Context — useful for route patterns, tenant IDs, etc.
   */
  attributes?: (c: any) => Record<string, any>;

  /**
   * Override the root-span name. Default: `${method} ${pathname}`.
   */
  spanNamer?: (c: any) => string;

  /**
   * Hono variable key used to publish the root span to handlers.
   * Default: `'rootSpan'`. Handlers can read with `c.get('rootSpan')`.
   */
  contextKey?: string;
}

/**
 * Hono-aware tracing middleware. Wraps each request in a root span,
 * records HTTP attributes, recordError() on thrown exceptions, setStatus
 * on 5xx responses, publishes the root span to `c.get('rootSpan')` and
 * makes it the AsyncLocalStorage active span for downstream `getActiveSpan()`
 * callers, and flushes tracer+metrics via `ctx.waitUntil` so ingest
 * doesn't block the response.
 *
 * ```ts
 * import { honoTracing } from '@stackbilt/worker-observability';
 *
 * app.use('*', honoTracing(obs, { skip: (c) => c.req.path === '/health' }));
 *
 * // Downstream handlers:
 * const child = c.get('rootSpan')?.startChild('scaffold.classify');
 * // ...or from deep code without threading:
 * const child = getActiveSpan()?.startChild('oracle.inference');
 * ```
 */
export function honoTracing(
  monitoring: HonoTracingMonitoring | null | undefined,
  options: HonoTracingOptions = {},
) {
  const contextKey = options.contextKey ?? 'rootSpan';

  return async (c: any, next: () => Promise<void>) => {
    const tracer = monitoring?.tracer;
    if (!tracer) return next();
    if (options.skip?.(c)) return next();

    const url = new URL(c.req.url);
    const parentContext = tracer.extract(c.req.raw.headers);
    const name = options.spanNamer ? options.spanNamer(c) : `${c.req.method} ${url.pathname}`;

    const baseAttrs: Record<string, any> = {
      'http.method': c.req.method,
      'http.target': url.pathname,
      'http.host': url.host,
      'http.scheme': url.protocol.replace(':', ''),
      'http.user_agent': c.req.header('user-agent'),
    };
    const extraAttrs = options.attributes?.(c) ?? {};

    const span = tracer.startSpan(name, {
      parent: parentContext || undefined,
      attributes: { ...baseAttrs, ...extraAttrs },
    });

    c.set(contextKey, span);
    c.set('traceId', span.getContext().traceId);

    try {
      await tracer.runWithSpan(span, async () => {
        try {
          await next();
          span.setAttributes({ 'http.status_code': c.res?.status });
          if (c.res && c.res.status >= 500) {
            span.setStatus('error');
          }
        } catch (err) {
          span.recordError(err as Error);
          span.setStatus('error');
          throw err;
        }
      });
    } finally {
      span.end();
      // Fire-and-forget flush — don't block the response. Safe no-op if
      // executionCtx isn't present (e.g., direct tests).
      const ctx = c.executionCtx as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
      const flushPromise = Promise.allSettled([
        tracer.flush(),
        monitoring?.metrics?.flush() ?? Promise.resolve(),
      ]);
      if (ctx?.waitUntil) {
        ctx.waitUntil(flushPromise);
      } else {
        await flushPromise;
      }
    }
  };
}

// Helper to trace async operations
export async function trace<T>(
  tracer: Tracer,
  operationName: string,
  fn: (span: Span) => Promise<T>,
  options?: {
    parent?: SpanContext;
    attributes?: Record<string, any>;
  }
): Promise<T> {
  const span = tracer.startSpan(operationName, options);

  try {
    const result = await fn(span);
    span.setStatus('ok');
    return result;
  } catch (error) {
    span.recordError(error as Error);
    throw error;
  } finally {
    span.end();
  }
}
