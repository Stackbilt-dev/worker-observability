/**
 * Metrics collection utilities
 */

import type {
  MetricPoint,
  MetricType,
  MetricUnit,
  MetricsSummary
} from './types';

export interface MetricsCollectorOptions {
  service: string;
  flushInterval?: number;
  batchSize?: number;
  export?: MetricsExporter;
}

export interface MetricsExporter {
  export(metrics: MetricPoint[]): Promise<void>;
  /**
   * Optional: exporters that buffer internally can expose a flush() hook to
   * be drained by MetricsCollector.flush(). Critical for Cloudflare Workers
   * where the isolate dies before a size-threshold auto-flush would fire.
   */
  flush?(): Promise<void>;
}

function hasExporterFlush(
  exporter: MetricsExporter | undefined
): exporter is MetricsExporter & { flush: () => Promise<void> } {
  return typeof exporter?.flush === 'function';
}

export class CloudflareAnalyticsExporter implements MetricsExporter {
  constructor(
    private analyticsEngine: AnalyticsEngineDataset,
    private dataset: string = 'metrics'
  ) {}

  async export(metrics: MetricPoint[]): Promise<void> {
    const promises = metrics.map(metric => {
      const indexes = [metric.name, metric.type];
      const blobs = [JSON.stringify({ tags: metric.tags, unit: metric.unit })];
      const doubles = [metric.value, metric.timestamp];

      return this.analyticsEngine.writeDataPoint({ indexes, blobs, doubles });
    });

    await Promise.all(promises);
  }
}

export class ConsoleExporter implements MetricsExporter {
  async export(metrics: MetricPoint[]): Promise<void> {
    console.log('[METRICS]', JSON.stringify(metrics, null, 2));
  }
}

export class DatadogMetricsExporter implements MetricsExporter {
  constructor(
    private apiKey: string,
    private apiUrl: string = 'https://api.datadoghq.com/api/v1/series',
    private options: {
      batchSize?: number;
      timeout?: number;
      retryAttempts?: number;
    } = {}
  ) {}

  async export(metrics: MetricPoint[]): Promise<void> {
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

  private async sendBatch(metrics: MetricPoint[]): Promise<void> {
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
      } catch (error) {
        console.error(`Datadog export attempt ${attempt} failed:`, error);

        if (attempt === retryAttempts) {
          throw error; // Final attempt failed
        }

        // Exponential backoff
        await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
      }
    }
  }

  private formatTags(tags?: Record<string, string>): string[] {
    if (!tags) return [];
    return Object.entries(tags).map(([key, value]) => `${key}:${value}`);
  }

  private mapMetricType(type: MetricType): string {
    switch (type) {
      case 'counter': return 'count';
      case 'gauge': return 'gauge';
      case 'histogram': return 'histogram';
      default: return 'gauge';
    }
  }

  private chunkArray<T>(array: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }
}

export class MetricsCollector {
  private buffer: MetricPoint[] = [];
  private timers: Map<string, number> = new Map();
  private counters: Map<string, number> = new Map();
  private gauges: Map<string, number> = new Map();
  private histograms: Map<string, number[]> = new Map();
  private flushTimer?: ReturnType<typeof setInterval>;
  private observers: Array<(metric: MetricPoint) => void> = [];

  constructor(private options: MetricsCollectorOptions) {
    if (options.flushInterval) {
      this.startAutoFlush(options.flushInterval);
    }
  }

  /**
   * Subscribe to every metric point as it is recorded.
   * Used by AlertManager to populate its evaluation cache.
   */
  addObserver(fn: (metric: MetricPoint) => void): void {
    this.observers.push(fn);
  }

  removeObserver(fn: (metric: MetricPoint) => void): void {
    this.observers = this.observers.filter(o => o !== fn);
  }

  /**
   * Increment a counter metric
   */
  increment(
    name: string,
    value: number = 1,
    tags?: Record<string, string>
  ): void {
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
  gauge(
    name: string,
    value: number,
    unit: MetricUnit = 'count',
    tags?: Record<string, string>
  ): void {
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
  histogram(
    name: string,
    value: number,
    unit: MetricUnit = 'milliseconds',
    tags?: Record<string, string>
  ): void {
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
  startTimer(name: string, tags?: Record<string, string>): () => void {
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
  async measure<T>(
    name: string,
    operation: () => Promise<T>,
    tags?: Record<string, string>
  ): Promise<T> {
    const endTimer = this.startTimer(name, tags);
    try {
      const result = await operation();
      endTimer();
      return result;
    } catch (error) {
      endTimer();
      this.increment(`${name}.error`, 1, { ...tags, error: 'true' });
      throw error;
    }
  }

  /**
   * Calculate percentile from histogram values
   */
  percentile(values: number[], p: number): number {
    if (values.length === 0) return 0;

    const sorted = values.sort((a, b) => a - b);
    const index = Math.ceil((p / 100) * sorted.length) - 1;
    return sorted[Math.max(0, index)];
  }

  /**
   * Get metrics summary
   */
  getSummary(period: { start: number; end: number }): MetricsSummary {
    const requests = this.counters.get('requests.total') || 0;
    const errors = this.counters.get('requests.error') || 0;
    const success = requests - errors;
    const duration = (period.end - period.start) / 1000; // in seconds

    const latencyValues = this.histograms.get('request.duration') || [];

    const errorTypes: Record<string, number> = {};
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
   * Flush metrics to exporter.
   *
   * Drains the collector's local buffer AND calls the exporter's own flush()
   * if it exposes one. See worker-observability#7 for why the second call
   * matters on Cloudflare Workers.
   */
  async flush(): Promise<void> {
    const exporter = this.options.export;
    if (this.buffer.length === 0 && !hasExporterFlush(exporter)) return;

    const metrics = [...this.buffer];
    this.buffer = [];

    if (exporter) {
      try {
        if (metrics.length > 0) {
          await exporter.export(metrics);
        }
        if (hasExporterFlush(exporter)) {
          await exporter.flush();
        }
      } catch (error) {
        console.error('Failed to export metrics:', error);
        // Re-add metrics to buffer on failure
        this.buffer.unshift(...metrics);
      }
    }
  }

  /**
   * Stop the collector
   */
  stop(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  private record(metric: MetricPoint): void {
    this.buffer.push(metric);
    this.observers.forEach(fn => fn(metric));

    if (this.options.batchSize && this.buffer.length >= this.options.batchSize) {
      this.flush().catch(console.error);
    }
  }

  private getKey(name: string, tags?: Record<string, string>): string {
    if (!tags) return name;

    const tagStr = Object.entries(tags)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v}`)
      .join(',');

    return `${name}[${tagStr}]`;
  }

  private startAutoFlush(interval: number): void {
    this.flushTimer = setInterval(() => {
      this.flush().catch(console.error);
    }, interval);
  }
}

// Metrics middleware for request tracking
export function metricsMiddleware(collector: MetricsCollector) {
  return async (c: any, next: () => Promise<void>) => {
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
    } catch (error) {
      collector.increment('requests.error', 1, {
        method: c.req.method,
        path: c.req.path,
        error: 'exception'
      });
      throw error;
    } finally {
      endTimer();
    }
  };
}

// Business Metrics tracker
export class BusinessMetrics {
  constructor(private collector: MetricsCollector) {}

  /**
   * Track workflow-specific business metrics
   */
  workflowCreated(tenantId: string, workflowType: string, workflowId: string): void {
    this.collector.increment('business.workflows.created', 1, {
      tenant_id: tenantId,
      workflow_type: workflowType
    });
  }

  workflowCompleted(tenantId: string, workflowType: string, duration: number, success: boolean): void {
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
  agentInvoked(tenantId: string, agentId: string, operation: string): void {
    this.collector.increment('business.agents.invocations', 1, {
      tenant_id: tenantId,
      agent_id: agentId,
      operation
    });
  }

  agentResponseTime(tenantId: string, agentId: string, operation: string, duration: number): void {
    this.collector.histogram('business.agents.response_time', duration, 'milliseconds', {
      tenant_id: tenantId,
      agent_id: agentId,
      operation
    });
  }

  agentTokensUsed(tenantId: string, agentId: string, provider: string, tokens: number): void {
    this.collector.gauge('business.agents.tokens_consumed', tokens, 'count', {
      tenant_id: tenantId,
      agent_id: agentId,
      provider
    });
  }

  /**
   * Track cost-related metrics
   */
  computeCost(tenantId: string, service: string, cost: number): void {
    this.collector.gauge('business.costs.compute', cost, 'dollars', {
      tenant_id: tenantId,
      service
    });
  }

  apiCost(tenantId: string, provider: string, cost: number): void {
    this.collector.gauge('business.costs.api', cost, 'dollars', {
      tenant_id: tenantId,
      provider
    });
  }

  /**
   * Track tenant-specific metrics
   */
  tenantActiveUsers(tenantId: string, count: number): void {
    this.collector.gauge('business.tenants.active_users', count, 'count', {
      tenant_id: tenantId
    });
  }

  tenantApiRequests(tenantId: string, endpoint: string): void {
    this.collector.increment('business.tenants.api_requests', 1, {
      tenant_id: tenantId,
      endpoint
    });
  }

  /**
   * Track performance against SLAs
   */
  slaCompliance(tenantId: string, metric: string, target: number, actual: number): void {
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
  serviceError(tenantId: string, service: string, errorType: string): void {
    this.collector.increment('business.errors.by_service', 1, {
      tenant_id: tenantId,
      service,
      error_type: errorType
    });
  }
}

// Helper to create standard workflow metrics
export function createWorkflowMetrics(collector: MetricsCollector) {
  return {
    workflowStarted: (workflowId: string, workflowName: string, tenantId?: string) => {
      collector.increment('workflow.started', 1, {
        workflow: workflowName,
        tenant_id: tenantId || 'unknown'
      });
      collector.gauge('workflow.active', 1, 'count', {
        workflow: workflowName,
        tenant_id: tenantId || 'unknown'
      });
    },

    workflowCompleted: (workflowId: string, workflowName: string, duration: number, tenantId?: string) => {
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

    workflowFailed: (workflowId: string, workflowName: string, error: string, tenantId?: string) => {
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

    stepStarted: (stepId: string, stepName: string, agentId: string, tenantId?: string) => {
      collector.increment('step.started', 1, {
        step: stepName,
        agent: agentId,
        tenant_id: tenantId || 'unknown'
      });
    },

    stepCompleted: (stepId: string, stepName: string, agentId: string, duration: number, tenantId?: string) => {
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

    stepFailed: (stepId: string, stepName: string, agentId: string, error: string, tenantId?: string) => {
      collector.increment('step.failed', 1, {
        step: stepName,
        agent: agentId,
        error,
        tenant_id: tenantId || 'unknown'
      });
    },

    stepRetried: (stepId: string, stepName: string, attempt: number, tenantId?: string) => {
      collector.increment('step.retry', 1, {
        step: stepName,
        attempt: String(attempt),
        tenant_id: tenantId || 'unknown'
      });
    }
  };
}
