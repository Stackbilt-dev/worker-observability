/**
 * @stackbilt/worker-observability
 *
 * Edge-native observability for Cloudflare Workers.
 * Health checks, structured logging, metrics, tracing, SLI/SLO monitoring, and alerting.
 */
export * from './types';
export { HealthChecker, HealthAggregator, commonChecks, createHealthEndpoint } from './health';
export type { HealthCheckContext, HealthCheckFunction } from './health';
export { Logger, ConsoleOutput, JSONOutput, CloudflareAnalyticsOutput, createLogger, requestLogger } from './logger';
export type { LoggerOptions, LogOutput } from './logger';
export { MetricsCollector, CloudflareAnalyticsExporter, ConsoleExporter, DatadogMetricsExporter, BusinessMetrics, metricsMiddleware, createWorkflowMetrics } from './metrics';
export type { MetricsCollectorOptions, MetricsExporter } from './metrics';
export { Tracer, Span, CloudflareTraceExporter, ConsoleTraceExporter, tracingMiddleware, trace } from './tracing';
export type { TracerOptions, SpanContext, SpanExporter } from './tracing';
export { InMemoryErrorTracker, withErrorTracking, ExponentialBackoffStrategy, CircuitBreaker, createGlobalErrorHandler } from './errors';
export type { ErrorTracker, TrackedError, ErrorStats, ErrorRecoveryStrategy } from './errors';
export { DashboardAggregator, createDashboardEndpoint, createHTMLDashboard } from './dashboard';
export type { DashboardService } from './dashboard';
export { SLIMonitor, AvailabilitySLI, LatencySLI, ErrorRateSLI, createStandardSLOs } from './sli-monitor';
export type { SLICalculator } from './sli-monitor';
export { AlertManager, createStandardAlerts } from './alert-manager';
export type { AlertContext } from './alert-manager';
export { StackbiltCloudExporter } from './stackbilt-exporter';
export type { StackbiltExporterOptions } from './stackbilt-exporter';
export { Redactor, createRedactor, DEFAULT_REDACTION_PATTERNS, DEFAULT_KEEP_LIST } from './redact';
import type { LogLevel, RedactionConfig } from './types';
import { Logger } from './logger';
import { MetricsCollector, BusinessMetrics } from './metrics';
import { Tracer } from './tracing';
import { InMemoryErrorTracker } from './errors';
import { HealthChecker, HealthAggregator } from './health';
import { SLIMonitor } from './sli-monitor';
import { AlertManager } from './alert-manager';
/**
 * Create a complete monitoring setup for a service
 */
export declare function createMonitoring(config: {
    service: string;
    version: string;
    environment?: string;
    tenantId?: string;
    analyticsEngine?: AnalyticsEngineDataset;
    datadogApiKey?: string;
    minLogLevel?: LogLevel;
    enableTracing?: boolean;
    tracingSampling?: number;
    enableSLOs?: boolean;
    enableAlerting?: boolean;
    /**
     * Stackbilt hosted observability backend.
     * When set, metrics/spans/logs flush to stackbilder.com/api/observe/ingest
     * and override analyticsEngine/datadogApiKey exporters.
     */
    stackbilt?: {
        endpoint?: string;
        token: string;
        flushInterval?: number;
        maxBatchSize?: number;
    };
    /**
     * Redaction of sensitive fields in logs, traces, and metric tags.
     * Enabled by default with the DEFAULT_REDACTION_PATTERNS deny-list
     * (authorization, cookie, token, secret, password, api key, session,
     * and common PII email fields). A single Redactor instance is built
     * here and shared across Logger, Tracer, and StackbiltCloudExporter.
     *
     * To opt out entirely (NOT RECOMMENDED in production):
     *   createMonitoring({ ..., redaction: { enabled: false } })
     *
     * To extend the deny-list with service-specific sensitive fields:
     *   createMonitoring({
     *     ...,
     *     redaction: {
     *       patterns: [/^x-stripe-signature$/i],
     *       fieldNames: ['stripe_customer_id'],
     *     },
     *   })
     */
    redaction?: RedactionConfig;
}): {
    logger: Logger;
    metrics: MetricsCollector;
    businessMetrics: BusinessMetrics;
    tracer: Tracer | null;
    errorTracker: InMemoryErrorTracker;
    healthChecker: HealthChecker;
    healthAggregator: HealthAggregator;
    sliMonitor: SLIMonitor | null;
    alertManager: AlertManager | null;
};
/**
 * Create standard middleware stack for monitoring
 */
export declare function createMonitoringMiddleware(monitoring: {
    logger: Logger;
    metrics: MetricsCollector;
    tracer?: Tracer | null;
}): any[];
//# sourceMappingURL=index.d.ts.map