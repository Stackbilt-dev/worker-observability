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
import type { MetricPoint, TraceSpan, LogEntry, AlertIncident } from './types';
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
/**
 * Unified exporter that implements MetricsExporter, SpanExporter, and LogOutput.
 * Single instance handles all three signal types via a shared buffer.
 */
export declare class StackbiltCloudExporter implements MetricsExporter, SpanExporter, LogOutput {
    private metrics;
    private spans;
    private logs;
    private alerts;
    private readonly service;
    private readonly endpoint;
    private readonly token;
    private readonly maxBatchSize;
    private readonly maxBatchBytes;
    private readonly onError;
    private readonly redactor;
    private flushPromise;
    private backoffUntil;
    constructor(opts: StackbiltExporterOptions);
    /** MetricsExporter.export */
    export(metrics: MetricPoint[]): Promise<void>;
    /** SpanExporter.export */
    export(spans: TraceSpan[]): Promise<void>;
    /** LogOutput.write */
    write(entry: LogEntry): Promise<void>;
    /** Enqueue an alert incident (called by AlertManager integration) */
    writeAlert(alert: AlertIncident): Promise<void>;
    /**
     * Force-flush the buffer. Safe to call explicitly before worker shutdown
     * via `ctx.waitUntil(exporter.flush())`.
     */
    flush(): Promise<void>;
    private maybeFlush;
    private doFlush;
    private estimateBytes;
}
//# sourceMappingURL=stackbilt-exporter.d.ts.map