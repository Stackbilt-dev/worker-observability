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
const DEFAULT_ENDPOINT = 'https://stackbilder.com/api/observe/ingest';
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
const DEFAULT_MAX_BATCH_SIZE = 100;
const DEFAULT_MAX_BATCH_BYTES = 50_000;
/**
 * Unified exporter that implements MetricsExporter, SpanExporter, and LogOutput.
 * Single instance handles all three signal types via a shared buffer.
 */
export class StackbiltCloudExporter {
    metrics = [];
    spans = [];
    logs = [];
    alerts = [];
    service;
    endpoint;
    token;
    maxBatchSize;
    maxBatchBytes;
    onError;
    redactor;
    flushPromise = null;
    backoffUntil = 0; // unix ms — skip flushes until this time after a 429/403
    constructor(opts) {
        if (!opts.service)
            throw new Error('StackbiltCloudExporter: service is required');
        if (!opts.token)
            throw new Error('StackbiltCloudExporter: token is required');
        this.service = opts.service;
        this.endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
        this.token = opts.token;
        this.maxBatchSize = opts.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
        this.maxBatchBytes = opts.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
        this.onError = opts.onError ?? ((err) => console.error('[stackbilt-observe]', err.message));
        this.redactor = opts.redactor ?? null;
    }
    async export(items) {
        if (items.length === 0)
            return;
        // Discriminate by presence of trace fields
        if ('traceId' in items[0] && 'spanId' in items[0]) {
            this.spans.push(...items);
        }
        else {
            this.metrics.push(...items);
        }
        await this.maybeFlush();
    }
    /** LogOutput.write */
    async write(entry) {
        this.logs.push(entry);
        await this.maybeFlush();
    }
    /** Enqueue an alert incident (called by AlertManager integration) */
    async writeAlert(alert) {
        this.alerts.push(alert);
        await this.maybeFlush();
    }
    /**
     * Force-flush the buffer. Safe to call explicitly before worker shutdown
     * via `ctx.waitUntil(exporter.flush())`.
     */
    async flush() {
        if (this.flushPromise)
            return this.flushPromise;
        this.flushPromise = this.doFlush().finally(() => {
            this.flushPromise = null;
        });
        return this.flushPromise;
    }
    async maybeFlush() {
        if (Date.now() < this.backoffUntil)
            return;
        const totalItems = this.metrics.length + this.spans.length + this.logs.length + this.alerts.length;
        if (totalItems === 0)
            return;
        if (totalItems < this.maxBatchSize) {
            // Check byte threshold
            const bytes = this.estimateBytes();
            if (bytes < this.maxBatchBytes)
                return;
        }
        await this.flush();
    }
    async doFlush() {
        // Snapshot + clear buffers before the async call so new items can accumulate during flight
        const payload = { service: this.service };
        if (this.metrics.length) {
            payload.metrics = this.metrics;
            this.metrics = [];
        }
        if (this.spans.length) {
            payload.spans = this.spans;
            this.spans = [];
        }
        if (this.logs.length) {
            payload.logs = this.logs;
            this.logs = [];
        }
        if (this.alerts.length) {
            payload.alerts = this.alerts;
            this.alerts = [];
        }
        const hasData = (payload.metrics?.length ?? 0) +
            (payload.spans?.length ?? 0) +
            (payload.logs?.length ?? 0) +
            (payload.alerts?.length ?? 0);
        if (hasData === 0)
            return;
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
            if (res.ok)
                return;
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
        }
        catch (err) {
            // Network error — drop batch, log it
            this.onError(err instanceof Error ? err : new Error(String(err)));
        }
    }
    estimateBytes() {
        // Rough estimate: avg 400 bytes per item
        return (this.metrics.length + this.spans.length + this.logs.length + this.alerts.length) * 400;
    }
}
//# sourceMappingURL=stackbilt-exporter.js.map