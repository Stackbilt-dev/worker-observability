/**
 * Distributed tracing utilities
 */
import type { TraceSpan, SpanStatus } from './types';
import type { Redactor } from './redact';
export interface TracerOptions {
    service: string;
    export?: SpanExporter;
    sampling?: number;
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
export declare class CloudflareTraceExporter implements SpanExporter {
    private analyticsEngine;
    private dataset;
    constructor(analyticsEngine: AnalyticsEngineDataset, dataset?: string);
    export(spans: TraceSpan[]): Promise<void>;
}
export declare class ConsoleTraceExporter implements SpanExporter {
    export(spans: TraceSpan[]): Promise<void>;
}
export declare class Span {
    private span;
    private tracer;
    private events;
    private links;
    private attributes;
    private endTime?;
    private status;
    constructor(span: Omit<TraceSpan, 'duration' | 'status' | 'events' | 'links'>, tracer: Tracer);
    /**
     * Set span attributes
     */
    setAttributes(attributes: Record<string, any>): this;
    /**
     * Add an event to the span
     */
    addEvent(name: string, attributes?: Record<string, any>): this;
    /**
     * Add a link to another span
     */
    addLink(context: SpanContext, attributes?: Record<string, any>): this;
    /**
     * Set the span status
     */
    setStatus(status: SpanStatus, message?: string): this;
    /**
     * Record an error
     */
    recordError(error: Error): this;
    /**
     * End the span
     */
    end(): void;
    /**
     * Get span context for propagation
     */
    getContext(): SpanContext;
}
export declare class Tracer {
    private options;
    private buffer;
    private activeSpans;
    private redactor;
    constructor(options: TracerOptions);
    /**
     * Start a new trace
     */
    startTrace(operationName: string, attributes?: Record<string, any>): Span;
    /**
     * Start a new span
     */
    startSpan(operationName: string, options?: {
        parent?: SpanContext;
        traceId?: string;
        spanId?: string;
        attributes?: Record<string, any>;
    }): Span;
    /**
     * Record a completed span
     */
    recordSpan(span: TraceSpan): void;
    /**
     * Flush buffered spans
     */
    flush(): Promise<void>;
    /**
     * Extract span context from headers
     */
    extract(headers: Headers): SpanContext | null;
    /**
     * Inject span context into headers
     */
    inject(context: SpanContext, headers: Headers): void;
    private generateTraceId;
    private generateSpanId;
}
export declare function tracingMiddleware(tracer: Tracer): (c: any, next: () => Promise<void>) => Promise<void>;
export declare function trace<T>(tracer: Tracer, operationName: string, fn: (span: Span) => Promise<T>, options?: {
    parent?: SpanContext;
    attributes?: Record<string, any>;
}): Promise<T>;
//# sourceMappingURL=tracing.d.ts.map