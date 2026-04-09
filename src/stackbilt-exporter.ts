/**
 * StackbiltCloudExporter — unified hosted ingest for stackbilder.com
 *
 * Implements MetricsExporter, SpanExporter, and LogOutput in a single class.
 * Buffers all three signal types and flushes to POST /api/observe/ingest as one
 * batch per flush — minimizing HTTP overhead vs three separate exporters.
 *
 * Usage:
 * ```ts
 * createMonitoring({
 *   service: 'my-worker',
 *   version: '1.0.0',
 *   stackbilt: {
 *     endpoint: 'https://stackbilder.com/api/observe/ingest',
 *     token: env.STACKBILT_OBSERVE_TOKEN,
 *   },
 * });
 * ```
 */

import type {
  MetricPoint,
  TraceSpan,
  LogEntry,
  AlertIncident,
} from './types';
import type { MetricsExporter } from './metrics';
import type { SpanExporter } from './tracing';
import type { LogOutput } from './logger';
import type { Redactor } from './redact';

export interface StackbiltExporterOptions {
  /** Service name — written to every ingested record */
  service: string;
  /** Hosted ingest endpoint (default: https://stackbilder.com/api/observe/ingest) */
  endpoint?: string;
  /** API key for authentication (ea_* format) */
  token: string;
  /**
   * Flush interval in ms (default: 30000 = 30s).
   * Buffer also flushes when batch size or byte threshold is hit.
   */
  flushInterval?: number;
  /** Max items to buffer before forced flush (default: 100) */
  maxBatchSize?: number;
  /** Max buffer bytes before forced flush (default: 50KB — half of 64KB API limit) */
  maxBatchBytes?: number;
  /** Called on ingest errors (for observability of the observability layer) */
  onError?: (err: Error) => void;
  /**
   * Optional final-pass Redactor applied to the entire outbound
   * payload just before the HTTPS POST. This is a belt-and-suspenders
   * guarantee: even if Logger/Tracer redaction is misconfigured,
   * nothing sensitive reaches stackbilder.com/observe. Typically
   * wired automatically by `createMonitoring({ redaction })`.
   */
  redactor?: Redactor;
}

interface IngestPayload {
  service: string;
  metrics?: MetricPoint[];
  spans?: TraceSpan[];
  logs?: LogEntry[];
  alerts?: AlertIncident[];
}

const DEFAULT_ENDPOINT = 'https://stackbilder.com/api/observe/ingest';
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
const DEFAULT_MAX_BATCH_SIZE = 100;
const DEFAULT_MAX_BATCH_BYTES = 50_000;

/**
 * Unified exporter that implements MetricsExporter, SpanExporter, and LogOutput.
 * Single instance handles all three signal types via a shared buffer.
 */
export class StackbiltCloudExporter implements MetricsExporter, SpanExporter, LogOutput {
  private metrics: MetricPoint[] = [];
  private spans: TraceSpan[] = [];
  private logs: LogEntry[] = [];
  private alerts: AlertIncident[] = [];

  private readonly service: string;
  private readonly endpoint: string;
  private readonly token: string;
  private readonly maxBatchSize: number;
  private readonly maxBatchBytes: number;
  private readonly onError: (err: Error) => void;
  private readonly redactor: Redactor | null;

  private flushPromise: Promise<void> | null = null;
  private backoffUntil = 0; // unix ms — skip flushes until this time after a 429/403

  constructor(opts: StackbiltExporterOptions) {
    if (!opts.service) throw new Error('StackbiltCloudExporter: service is required');
    if (!opts.token) throw new Error('StackbiltCloudExporter: token is required');

    this.service = opts.service;
    this.endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
    this.token = opts.token;
    this.maxBatchSize = opts.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.maxBatchBytes = opts.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
    this.onError = opts.onError ?? ((err) => console.error('[stackbilt-observe]', err.message));
    this.redactor = opts.redactor ?? null;
  }

  /** MetricsExporter.export */
  async export(metrics: MetricPoint[]): Promise<void>;
  /** SpanExporter.export */
  async export(spans: TraceSpan[]): Promise<void>;
  async export(items: MetricPoint[] | TraceSpan[]): Promise<void> {
    if (items.length === 0) return;

    // Discriminate by presence of trace fields
    if ('traceId' in items[0] && 'spanId' in items[0]) {
      this.spans.push(...(items as TraceSpan[]));
    } else {
      this.metrics.push(...(items as MetricPoint[]));
    }

    await this.maybeFlush();
  }

  /** LogOutput.write */
  async write(entry: LogEntry): Promise<void> {
    this.logs.push(entry);
    await this.maybeFlush();
  }

  /** Enqueue an alert incident (called by AlertManager integration) */
  async writeAlert(alert: AlertIncident): Promise<void> {
    this.alerts.push(alert);
    await this.maybeFlush();
  }

  /**
   * Force-flush the buffer. Safe to call explicitly before worker shutdown
   * via `ctx.waitUntil(exporter.flush())`.
   */
  async flush(): Promise<void> {
    if (this.flushPromise) return this.flushPromise;

    this.flushPromise = this.doFlush().finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  private async maybeFlush(): Promise<void> {
    if (Date.now() < this.backoffUntil) return;

    const totalItems = this.metrics.length + this.spans.length + this.logs.length + this.alerts.length;
    if (totalItems === 0) return;
    if (totalItems < this.maxBatchSize) {
      // Check byte threshold
      const bytes = this.estimateBytes();
      if (bytes < this.maxBatchBytes) return;
    }

    await this.flush();
  }

  private async doFlush(): Promise<void> {
    // Snapshot + clear buffers before the async call so new items can accumulate during flight
    const payload: IngestPayload = { service: this.service };
    if (this.metrics.length) { payload.metrics = this.metrics; this.metrics = []; }
    if (this.spans.length)   { payload.spans = this.spans;     this.spans = []; }
    if (this.logs.length)    { payload.logs = this.logs;       this.logs = []; }
    if (this.alerts.length)  { payload.alerts = this.alerts;   this.alerts = []; }

    const hasData =
      (payload.metrics?.length ?? 0) +
      (payload.spans?.length ?? 0) +
      (payload.logs?.length ?? 0) +
      (payload.alerts?.length ?? 0);

    if (hasData === 0) return;

    // Final redaction pass before egress. Even if consumers forgot to
    // configure Logger/Tracer redaction, this catches sensitive fields
    // that slipped into span attributes, log metadata, or metric tags.
    const safePayload = this.redactor ? this.redactor.redact(payload) : payload;

    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.token}`,
        },
        body: JSON.stringify(safePayload),
      });

      if (res.ok) return;

      // Handle cost guard responses — back off, don't retry spam
      if (res.status === 403) {
        // Worker cap exceeded — this is a persistent condition, back off for a long time
        this.backoffUntil = Date.now() + 15 * 60 * 1000; // 15 min
        this.onError(new Error(`Worker cap exceeded (403) — backing off for 15 minutes`));
        return;
      }

      if (res.status === 429) {
        // Daily budget or rate limit — respect Retry-After if present
        const retryAfter = parseInt(res.headers.get('retry-after') ?? '60', 10);
        this.backoffUntil = Date.now() + Math.max(retryAfter * 1000, 60_000);
        this.onError(new Error(`Rate limited (429) — backing off for ${retryAfter}s`));
        return;
      }

      if (res.status === 413) {
        // Payload too large — drop silently, reduce batch size next time
        this.onError(new Error(`Payload too large (413) — consider lowering maxBatchSize`));
        return;
      }

      // Other errors — drop the batch, log it. Don't re-enqueue to avoid memory growth.
      const body = await res.text().catch(() => '');
      this.onError(new Error(`Ingest failed: ${res.status} ${body.slice(0, 200)}`));
    } catch (err) {
      // Network error — drop batch, log it
      this.onError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private estimateBytes(): number {
    // Rough estimate: avg 400 bytes per item
    return (this.metrics.length + this.spans.length + this.logs.length + this.alerts.length) * 400;
  }
}
