/**
 * Metrics collection utilities
 */
export class CloudflareAnalyticsExporter {
    analyticsEngine;
    dataset;
    constructor(analyticsEngine, dataset = 'metrics') {
        this.analyticsEngine = analyticsEngine;
        this.dataset = dataset;
    }
    async export(metrics) {
        const promises = metrics.map(metric => {
            const indexes = [metric.name, metric.type];
            const blobs = [JSON.stringify({ tags: metric.tags, unit: metric.unit })];
            const doubles = [metric.value, metric.timestamp];
            return this.analyticsEngine.writeDataPoint({ indexes, blobs, doubles });
        });
        await Promise.all(promises);
    }
}
export class ConsoleExporter {
    async export(metrics) {
        console.log('[METRICS]', JSON.stringify(metrics, null, 2));
    }
}
export class DatadogMetricsExporter {
    apiKey;
    apiUrl;
    options;
    constructor(apiKey, apiUrl = 'https://api.datadoghq.com/api/v1/series', options = {}) {
        this.apiKey = apiKey;
        this.apiUrl = apiUrl;
        this.options = options;
    }
    async export(metrics) {
        if (!this.apiKey) {
            console.warn('Datadog API key not configured, metrics not sent');
            return;
        }
        const batchSize = this.options.batchSize || 100;
        const batches = this.chunkArray(metrics, batchSize);
        // Process batches in parallel with limited concurrency
        const maxConcurrent = 3;
        for (let i = 0; i < batches.length; i += maxConcurrent) {
            const batch = batches.slice(i, i + maxConcurrent);
            await Promise.allSettled(batch.map(b => this.sendBatch(b)));
        }
    }
    async sendBatch(metrics) {
        const payload = {
            series: metrics.map(metric => ({
                metric: metric.name,
                points: [[metric.timestamp / 1000, metric.value]], // Datadog expects seconds
                tags: this.formatTags(metric.tags),
                host: 'cloudflare-workers',
                type: this.mapMetricType(metric.type)
            }))
        };
        const retryAttempts = this.options.retryAttempts || 3;
        for (let attempt = 1; attempt <= retryAttempts; attempt++) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), this.options.timeout || 10000);
                const response = await fetch(this.apiUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'DD-API-KEY': this.apiKey,
                    },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                });
                clearTimeout(timeoutId);
                if (!response.ok) {
                    throw new Error(`Datadog API error: ${response.status} ${response.statusText}`);
                }
                return; // Success, exit retry loop
            }
            catch (error) {
                console.error(`Datadog export attempt ${attempt} failed:`, error);
                if (attempt === retryAttempts) {
                    throw error; // Final attempt failed
                }
                // Exponential backoff
                await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
            }
        }
    }
    formatTags(tags) {
        if (!tags)
            return [];
        return Object.entries(tags).map(([key, value]) => `${key}:${value}`);
    }
    mapMetricType(type) {
        switch (type) {
            case 'counter': return 'count';
            case 'gauge': return 'gauge';
            case 'histogram': return 'histogram';
            default: return 'gauge';
        }
    }
    chunkArray(array, size) {
        const chunks = [];
        for (let i = 0; i < array.length; i += size) {
            chunks.push(array.slice(i, i + size));
        }
        return chunks;
    }
}
export class MetricsCollector {
    options;
    buffer = [];
    timers = new Map();
    counters = new Map();
    gauges = new Map();
    histograms = new Map();
    flushTimer;
    observers = [];
    constructor(options) {
        this.options = options;
        if (options.flushInterval) {
            this.startAutoFlush(options.flushInterval);
        }
    }
    /**
     * Subscribe to every metric point as it is recorded.
     * Used by AlertManager to populate its evaluation cache.
     */
    addObserver(fn) {
        this.observers.push(fn);
    }
    removeObserver(fn) {
        this.observers = this.observers.filter(o => o !== fn);
    }
    /**
     * Increment a counter metric
     */
    increment(name, value = 1, tags) {
        const key = this.getKey(name, tags);
        const current = this.counters.get(key) || 0;
        this.counters.set(key, current + value);
        this.record({
            name,
            value: current + value,
            unit: 'count',
            timestamp: Date.now(),
            tags,
            type: 'counter'
        });
    }
    /**
     * Set a gauge metric
     */
    gauge(name, value, unit = 'count', tags) {
        const key = this.getKey(name, tags);
        this.gauges.set(key, value);
        this.record({
            name,
            value,
            unit,
            timestamp: Date.now(),
            tags,
            type: 'gauge'
        });
    }
    /**
     * Record a value in a histogram
     */
    histogram(name, value, unit = 'milliseconds', tags) {
        const key = this.getKey(name, tags);
        const values = this.histograms.get(key) || [];
        values.push(value);
        this.histograms.set(key, values);
        this.record({
            name,
            value,
            unit,
            timestamp: Date.now(),
            tags,
            type: 'histogram'
        });
    }
    /**
     * Start a timer
     */
    startTimer(name, tags) {
        const key = this.getKey(name, tags);
        const startTime = Date.now();
        this.timers.set(key, startTime);
        return () => {
            const duration = Date.now() - startTime;
            this.timers.delete(key);
            this.histogram(name, duration, 'milliseconds', tags);
        };
    }
    /**
     * Measure async operation duration
     */
    async measure(name, operation, tags) {
        const endTimer = this.startTimer(name, tags);
        try {
            const result = await operation();
            endTimer();
            return result;
        }
        catch (error) {
            endTimer();
            this.increment(`${name}.error`, 1, { ...tags, error: 'true' });
            throw error;
        }
    }
    /**
     * Calculate percentile from histogram values
     */
    percentile(values, p) {
        if (values.length === 0)
            return 0;
        const sorted = values.sort((a, b) => a - b);
        const index = Math.ceil((p / 100) * sorted.length) - 1;
        return sorted[Math.max(0, index)];
    }
    /**
     * Get metrics summary
     */
    getSummary(period) {
        const requests = this.counters.get('requests.total') || 0;
        const errors = this.counters.get('requests.error') || 0;
        const success = requests - errors;
        const duration = (period.end - period.start) / 1000; // in seconds
        const latencyValues = this.histograms.get('request.duration') || [];
        const errorTypes = {};
        this.counters.forEach((value, key) => {
            if (key.startsWith('error.')) {
                const errorType = key.substring(6);
                errorTypes[errorType] = value;
            }
        });
        return {
            service: this.options.service,
            period,
            metrics: {
                requests: {
                    total: requests,
                    success,
                    error: errors,
                    rate: requests / duration
                },
                latency: {
                    p50: this.percentile(latencyValues, 50),
                    p95: this.percentile(latencyValues, 95),
                    p99: this.percentile(latencyValues, 99),
                    avg: latencyValues.reduce((a, b) => a + b, 0) / (latencyValues.length || 1)
                },
                errors: {
                    total: errors,
                    rate: errors / duration,
                    byType: errorTypes
                }
            }
        };
    }
    /**
     * Flush metrics to exporter
     */
    async flush() {
        if (this.buffer.length === 0)
            return;
        const metrics = [...this.buffer];
        this.buffer = [];
        if (this.options.export) {
            try {
                await this.options.export.export(metrics);
            }
            catch (error) {
                console.error('Failed to export metrics:', error);
                // Re-add metrics to buffer on failure
                this.buffer.unshift(...metrics);
            }
        }
    }
    /**
     * Stop the collector
     */
    stop() {
        if (this.flushTimer) {
            clearInterval(this.flushTimer);
            this.flushTimer = undefined;
        }
    }
    record(metric) {
        this.buffer.push(metric);
        this.observers.forEach(fn => fn(metric));
        if (this.options.batchSize && this.buffer.length >= this.options.batchSize) {
            this.flush().catch(console.error);
        }
    }
    getKey(name, tags) {
        if (!tags)
            return name;
        const tagStr = Object.entries(tags)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}:${v}`)
            .join(',');
        return `${name}[${tagStr}]`;
    }
    startAutoFlush(interval) {
        this.flushTimer = setInterval(() => {
            this.flush().catch(console.error);
        }, interval);
    }
}
// Metrics middleware for request tracking
export function metricsMiddleware(collector) {
    return async (c, next) => {
        const endTimer = collector.startTimer('request.duration', {
            method: c.req.method,
            path: c.req.path
        });
        collector.increment('requests.total', 1, {
            method: c.req.method,
            path: c.req.path
        });
        try {
            await next();
            collector.increment('requests.success', 1, {
                method: c.req.method,
                path: c.req.path,
                status: String(c.res.status)
            });
            if (c.res.status >= 400) {
                collector.increment('requests.error', 1, {
                    method: c.req.method,
                    path: c.req.path,
                    status: String(c.res.status)
                });
            }
        }
        catch (error) {
            collector.increment('requests.error', 1, {
                method: c.req.method,
                path: c.req.path,
                error: 'exception'
            });
            throw error;
        }
        finally {
            endTimer();
        }
    };
}
// Business Metrics tracker
export class BusinessMetrics {
    collector;
    constructor(collector) {
        this.collector = collector;
    }
    /**
     * Track workflow-specific business metrics
     */
    workflowCreated(tenantId, workflowType, workflowId) {
        this.collector.increment('business.workflows.created', 1, {
            tenant_id: tenantId,
            workflow_type: workflowType
        });
    }
    workflowCompleted(tenantId, workflowType, duration, success) {
        this.collector.increment('business.workflows.completed', 1, {
            tenant_id: tenantId,
            workflow_type: workflowType,
            success: success.toString()
        });
        if (success) {
            this.collector.histogram('business.workflows.completion_time', duration, 'milliseconds', {
                tenant_id: tenantId,
                workflow_type: workflowType
            });
        }
    }
    /**
     * Track agent usage and performance
     */
    agentInvoked(tenantId, agentId, operation) {
        this.collector.increment('business.agents.invocations', 1, {
            tenant_id: tenantId,
            agent_id: agentId,
            operation
        });
    }
    agentResponseTime(tenantId, agentId, operation, duration) {
        this.collector.histogram('business.agents.response_time', duration, 'milliseconds', {
            tenant_id: tenantId,
            agent_id: agentId,
            operation
        });
    }
    agentTokensUsed(tenantId, agentId, provider, tokens) {
        this.collector.gauge('business.agents.tokens_consumed', tokens, 'count', {
            tenant_id: tenantId,
            agent_id: agentId,
            provider
        });
    }
    /**
     * Track cost-related metrics
     */
    computeCost(tenantId, service, cost) {
        this.collector.gauge('business.costs.compute', cost, 'dollars', {
            tenant_id: tenantId,
            service
        });
    }
    apiCost(tenantId, provider, cost) {
        this.collector.gauge('business.costs.api', cost, 'dollars', {
            tenant_id: tenantId,
            provider
        });
    }
    /**
     * Track tenant-specific metrics
     */
    tenantActiveUsers(tenantId, count) {
        this.collector.gauge('business.tenants.active_users', count, 'count', {
            tenant_id: tenantId
        });
    }
    tenantApiRequests(tenantId, endpoint) {
        this.collector.increment('business.tenants.api_requests', 1, {
            tenant_id: tenantId,
            endpoint
        });
    }
    /**
     * Track performance against SLAs
     */
    slaCompliance(tenantId, metric, target, actual) {
        const compliance = actual >= target ? 1 : 0;
        this.collector.gauge('business.sla.compliance', compliance, 'percent', {
            tenant_id: tenantId,
            metric,
            target: target.toString()
        });
        this.collector.gauge(`business.sla.${metric}`, actual, 'percent', {
            tenant_id: tenantId
        });
    }
    /**
     * Track error rates by tenant and service
     */
    serviceError(tenantId, service, errorType) {
        this.collector.increment('business.errors.by_service', 1, {
            tenant_id: tenantId,
            service,
            error_type: errorType
        });
    }
}
// Helper to create standard workflow metrics
export function createWorkflowMetrics(collector) {
    return {
        workflowStarted: (workflowId, workflowName, tenantId) => {
            collector.increment('workflow.started', 1, {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
            collector.gauge('workflow.active', 1, 'count', {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
        },
        workflowCompleted: (workflowId, workflowName, duration, tenantId) => {
            collector.increment('workflow.completed', 1, {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
            collector.histogram('workflow.duration', duration, 'milliseconds', {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
            collector.gauge('workflow.active', -1, 'count', {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
        },
        workflowFailed: (workflowId, workflowName, error, tenantId) => {
            collector.increment('workflow.failed', 1, {
                workflow: workflowName,
                error,
                tenant_id: tenantId || 'unknown'
            });
            collector.gauge('workflow.active', -1, 'count', {
                workflow: workflowName,
                tenant_id: tenantId || 'unknown'
            });
        },
        stepStarted: (stepId, stepName, agentId, tenantId) => {
            collector.increment('step.started', 1, {
                step: stepName,
                agent: agentId,
                tenant_id: tenantId || 'unknown'
            });
        },
        stepCompleted: (stepId, stepName, agentId, duration, tenantId) => {
            collector.increment('step.completed', 1, {
                step: stepName,
                agent: agentId,
                tenant_id: tenantId || 'unknown'
            });
            collector.histogram('step.duration', duration, 'milliseconds', {
                step: stepName,
                agent: agentId,
                tenant_id: tenantId || 'unknown'
            });
        },
        stepFailed: (stepId, stepName, agentId, error, tenantId) => {
            collector.increment('step.failed', 1, {
                step: stepName,
                agent: agentId,
                error,
                tenant_id: tenantId || 'unknown'
            });
        },
        stepRetried: (stepId, stepName, attempt, tenantId) => {
            collector.increment('step.retry', 1, {
                step: stepName,
                attempt: String(attempt),
                tenant_id: tenantId || 'unknown'
            });
        }
    };
}
//# sourceMappingURL=metrics.js.map