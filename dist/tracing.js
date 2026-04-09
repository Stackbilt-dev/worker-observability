/**
 * Distributed tracing utilities
 */
export class CloudflareTraceExporter {
    analyticsEngine;
    dataset;
    constructor(analyticsEngine, dataset = 'traces') {
        this.analyticsEngine = analyticsEngine;
        this.dataset = dataset;
    }
    async export(spans) {
        const promises = spans.map(span => {
            const indexes = [span.service, span.operationName];
            const blobs = [JSON.stringify(span)];
            const doubles = [span.startTime, span.duration || 0];
            return this.analyticsEngine.writeDataPoint({ indexes, blobs, doubles });
        });
        await Promise.all(promises);
    }
}
export class ConsoleTraceExporter {
    async export(spans) {
        console.log('[TRACES]', JSON.stringify(spans, null, 2));
    }
}
export class Span {
    span;
    tracer;
    events = [];
    links = [];
    attributes = {};
    endTime;
    status = 'ok';
    constructor(span, tracer) {
        this.span = span;
        this.tracer = tracer;
    }
    /**
     * Set span attributes
     */
    setAttributes(attributes) {
        Object.assign(this.attributes, attributes);
        return this;
    }
    /**
     * Add an event to the span
     */
    addEvent(name, attributes) {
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
    addLink(context, attributes) {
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
    setStatus(status, message) {
        this.status = status;
        if (message) {
            this.setAttributes({ statusMessage: message });
        }
        return this;
    }
    /**
     * Record an error
     */
    recordError(error) {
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
    end() {
        if (this.endTime)
            return; // Already ended
        this.endTime = Date.now();
        const duration = this.endTime - this.span.startTime;
        const completeSpan = {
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
    getContext() {
        return {
            traceId: this.span.traceId,
            spanId: this.span.spanId
        };
    }
}
export class Tracer {
    options;
    buffer = [];
    activeSpans = new Map();
    redactor;
    constructor(options) {
        this.options = options;
        this.redactor = options.redactor ?? null;
    }
    /**
     * Start a new trace
     */
    startTrace(operationName, attributes) {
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
    startSpan(operationName, options) {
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
        const span = new Span({
            traceId,
            spanId,
            parentSpanId,
            operationName,
            service: this.options.service,
            startTime: Date.now(),
            attributes: options?.attributes
        }, this);
        this.activeSpans.set(spanId, span);
        return span;
    }
    /**
     * Record a completed span
     */
    recordSpan(span) {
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
    async flush() {
        if (this.buffer.length === 0)
            return;
        const spans = [...this.buffer];
        this.buffer = [];
        if (this.options.export) {
            try {
                await this.options.export.export(spans);
            }
            catch (error) {
                console.error('Failed to export traces:', error);
                // Re-add spans to buffer on failure
                this.buffer.unshift(...spans);
            }
        }
    }
    /**
     * Extract span context from headers
     */
    extract(headers) {
        const traceParent = headers.get('traceparent');
        if (!traceParent)
            return null;
        // Parse W3C Trace Context format
        // 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
        const parts = traceParent.split('-');
        if (parts.length !== 4)
            return null;
        return {
            traceId: parts[1],
            spanId: parts[2],
            traceFlags: parseInt(parts[3], 16)
        };
    }
    /**
     * Inject span context into headers
     */
    inject(context, headers) {
        // W3C Trace Context format
        const traceParent = `00-${context.traceId}-${context.spanId}-${(context.traceFlags || 0).toString(16).padStart(2, '0')}`;
        headers.set('traceparent', traceParent);
        if (context.traceState) {
            headers.set('tracestate', context.traceState);
        }
    }
    generateTraceId() {
        return crypto.randomUUID().replace(/-/g, '');
    }
    generateSpanId() {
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
        }, null);
    }
    setAttributes() { return this; }
    addEvent() { return this; }
    addLink() { return this; }
    setStatus() { return this; }
    recordError() { return this; }
    end() { }
    getContext() {
        return { traceId: '', spanId: '' };
    }
}
// Tracing middleware
export function tracingMiddleware(tracer) {
    return async (c, next) => {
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
        }
        catch (error) {
            span.recordError(error);
            throw error;
        }
        finally {
            span.end();
        }
    };
}
// Helper to trace async operations
export async function trace(tracer, operationName, fn, options) {
    const span = tracer.startSpan(operationName, options);
    try {
        const result = await fn(span);
        span.setStatus('ok');
        return result;
    }
    catch (error) {
        span.recordError(error);
        throw error;
    }
    finally {
        span.end();
    }
}
//# sourceMappingURL=tracing.js.map