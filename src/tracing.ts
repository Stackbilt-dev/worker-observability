/**
 * Distributed tracing utilities
 */

import type {
  TraceSpan,
  SpanStatus,
  SpanEvent,
  SpanLink
} from './types';
import type { Redactor } from './redact';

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
  /**
   * Optional: exporters that buffer internally can expose a flush() hook to
   * be drained by Tracer.flush(). Critical for Cloudflare Workers where the
   * isolate dies before a size-threshold auto-flush would fire.
   */
  flush?(): Promise<void>;
}

function hasExporterFlush(
  exporter: SpanExporter | undefined
): exporter is SpanExporter & { flush: () => Promise<void> } {
  return typeof exporter?.flush === 'function';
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
   * Flush buffered spans.
   *
   * Drains the tracer's local buffer into the configured exporter AND then
   * calls the exporter's own flush() if it exposes one. This matters on
   * Cloudflare Workers, where the default exporter (StackbiltCloudExporter)
   * buffers across requests and only POSTs at a size/byte threshold. In a
   * low-volume isolate that threshold is rarely reached before eviction, so
   * without the second flush call the spans die with the isolate. See
   * worker-observability#7.
   */
  async flush(): Promise<void> {
    if (this.buffer.length === 0 && !hasExporterFlush(this.options.export)) return;

    const spans = [...this.buffer];
    this.buffer = [];

    if (this.options.export) {
      try {
        if (spans.length > 0) {
          await this.options.export.export(spans);
        }
        if (hasExporterFlush(this.options.export)) {
          await this.options.export.flush();
        }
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
