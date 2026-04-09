/**
 * Metrics collection utilities
 */
import type { MetricPoint, MetricUnit, MetricsSummary } from './types';
export interface MetricsCollectorOptions {
    service: string;
    flushInterval?: number;
    batchSize?: number;
    export?: MetricsExporter;
}
export interface MetricsExporter {
    export(metrics: MetricPoint[]): Promise<void>;
}
export declare class CloudflareAnalyticsExporter implements MetricsExporter {
    private analyticsEngine;
    private dataset;
    constructor(analyticsEngine: AnalyticsEngineDataset, dataset?: string);
    export(metrics: MetricPoint[]): Promise<void>;
}
export declare class ConsoleExporter implements MetricsExporter {
    export(metrics: MetricPoint[]): Promise<void>;
}
export declare class DatadogMetricsExporter implements MetricsExporter {
    private apiKey;
    private apiUrl;
    private options;
    constructor(apiKey: string, apiUrl?: string, options?: {
        batchSize?: number;
        timeout?: number;
        retryAttempts?: number;
    });
    export(metrics: MetricPoint[]): Promise<void>;
    private sendBatch;
    private formatTags;
    private mapMetricType;
    private chunkArray;
}
export declare class MetricsCollector {
    private options;
    private buffer;
    private timers;
    private counters;
    private gauges;
    private histograms;
    private flushTimer?;
    private observers;
    constructor(options: MetricsCollectorOptions);
    /**
     * Subscribe to every metric point as it is recorded.
     * Used by AlertManager to populate its evaluation cache.
     */
    addObserver(fn: (metric: MetricPoint) => void): void;
    removeObserver(fn: (metric: MetricPoint) => void): void;
    /**
     * Increment a counter metric
     */
    increment(name: string, value?: number, tags?: Record<string, string>): void;
    /**
     * Set a gauge metric
     */
    gauge(name: string, value: number, unit?: MetricUnit, tags?: Record<string, string>): void;
    /**
     * Record a value in a histogram
     */
    histogram(name: string, value: number, unit?: MetricUnit, tags?: Record<string, string>): void;
    /**
     * Start a timer
     */
    startTimer(name: string, tags?: Record<string, string>): () => void;
    /**
     * Measure async operation duration
     */
    measure<T>(name: string, operation: () => Promise<T>, tags?: Record<string, string>): Promise<T>;
    /**
     * Calculate percentile from histogram values
     */
    percentile(values: number[], p: number): number;
    /**
     * Get metrics summary
     */
    getSummary(period: {
        start: number;
        end: number;
    }): MetricsSummary;
    /**
     * Flush metrics to exporter
     */
    flush(): Promise<void>;
    /**
     * Stop the collector
     */
    stop(): void;
    private record;
    private getKey;
    private startAutoFlush;
}
export declare function metricsMiddleware(collector: MetricsCollector): (c: any, next: () => Promise<void>) => Promise<void>;
export declare class BusinessMetrics {
    private collector;
    constructor(collector: MetricsCollector);
    /**
     * Track workflow-specific business metrics
     */
    workflowCreated(tenantId: string, workflowType: string, workflowId: string): void;
    workflowCompleted(tenantId: string, workflowType: string, duration: number, success: boolean): void;
    /**
     * Track agent usage and performance
     */
    agentInvoked(tenantId: string, agentId: string, operation: string): void;
    agentResponseTime(tenantId: string, agentId: string, operation: string, duration: number): void;
    agentTokensUsed(tenantId: string, agentId: string, provider: string, tokens: number): void;
    /**
     * Track cost-related metrics
     */
    computeCost(tenantId: string, service: string, cost: number): void;
    apiCost(tenantId: string, provider: string, cost: number): void;
    /**
     * Track tenant-specific metrics
     */
    tenantActiveUsers(tenantId: string, count: number): void;
    tenantApiRequests(tenantId: string, endpoint: string): void;
    /**
     * Track performance against SLAs
     */
    slaCompliance(tenantId: string, metric: string, target: number, actual: number): void;
    /**
     * Track error rates by tenant and service
     */
    serviceError(tenantId: string, service: string, errorType: string): void;
}
export declare function createWorkflowMetrics(collector: MetricsCollector): {
    workflowStarted: (workflowId: string, workflowName: string, tenantId?: string) => void;
    workflowCompleted: (workflowId: string, workflowName: string, duration: number, tenantId?: string) => void;
    workflowFailed: (workflowId: string, workflowName: string, error: string, tenantId?: string) => void;
    stepStarted: (stepId: string, stepName: string, agentId: string, tenantId?: string) => void;
    stepCompleted: (stepId: string, stepName: string, agentId: string, duration: number, tenantId?: string) => void;
    stepFailed: (stepId: string, stepName: string, agentId: string, error: string, tenantId?: string) => void;
    stepRetried: (stepId: string, stepName: string, attempt: number, tenantId?: string) => void;
};
//# sourceMappingURL=metrics.d.ts.map