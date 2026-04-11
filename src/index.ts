/**
 * @stackbilt/worker-observability
 *
 * Edge-native observability for Cloudflare Workers.
 * Health checks, structured logging, metrics, tracing, SLI/SLO monitoring, and alerting.
 */

// Export all types
export * from './types';

// Export health check utilities
export {
  HealthChecker,
  HealthAggregator,
  commonChecks,
  createHealthEndpoint
} from './health';
export type {
  HealthCheckContext,
  HealthCheckFunction
} from './health';

// Export logging utilities
export {
  Logger,
  ConsoleOutput,
  JSONOutput,
  CloudflareAnalyticsOutput,
  createLogger,
  requestLogger
} from './logger';
export type {
  LoggerOptions,
  LogOutput
} from './logger';

// Export metrics utilities
export {
  MetricsCollector,
  CloudflareAnalyticsExporter,
  ConsoleExporter,
  DatadogMetricsExporter,
  BusinessMetrics,
  metricsMiddleware,
  createWorkflowMetrics
} from './metrics';
export type {
  MetricsCollectorOptions,
  MetricsExporter
} from './metrics';

// Export tracing utilities
export {
  Tracer,
  Span,
  CloudflareTraceExporter,
  ConsoleTraceExporter,
  tracingMiddleware,
  trace,
  honoTracing,
  getActiveSpan
} from './tracing';
export type {
  TracerOptions,
  SpanContext,
  SpanExporter,
  HonoTracingMonitoring,
  HonoTracingOptions
} from './tracing';

// Export error tracking utilities
export {
  InMemoryErrorTracker,
  withErrorTracking,
  ExponentialBackoffStrategy,
  CircuitBreaker,
  createGlobalErrorHandler
} from './errors';
export type {
  ErrorTracker,
  TrackedError,
  ErrorStats,
  ErrorRecoveryStrategy
} from './errors';

// Export dashboard utilities
export {
  DashboardAggregator,
  createDashboardEndpoint,
  createHTMLDashboard
} from './dashboard';
export type {
  DashboardService
} from './dashboard';

// Export SLI/SLO monitoring utilities
export {
  SLIMonitor,
  AvailabilitySLI,
  LatencySLI,
  ErrorRateSLI,
  createStandardSLOs
} from './sli-monitor';
export type {
  SLICalculator
} from './sli-monitor';

// Export alert management utilities
export {
  AlertManager,
  createStandardAlerts
} from './alert-manager';
export type {
  AlertContext
} from './alert-manager';

// Export hosted stackbilt.com ingest exporter
export { StackbiltCloudExporter } from './stackbilt-exporter';
export type { StackbiltExporterOptions } from './stackbilt-exporter';

// Export redaction utilities
export { Redactor, createRedactor, DEFAULT_REDACTION_PATTERNS, DEFAULT_KEEP_LIST } from './redact';

// Local imports for convenience functions
import type { LogLevel, RedactionConfig } from './types';
import { Logger, createLogger, CloudflareAnalyticsOutput, JSONOutput, requestLogger } from './logger';
import { MetricsCollector, CloudflareAnalyticsExporter, ConsoleExporter, DatadogMetricsExporter, BusinessMetrics, metricsMiddleware } from './metrics';
import { Tracer, CloudflareTraceExporter, ConsoleTraceExporter, tracingMiddleware } from './tracing';
import { InMemoryErrorTracker } from './errors';
import { HealthChecker, HealthAggregator } from './health';
import { SLIMonitor, AvailabilitySLI, LatencySLI, ErrorRateSLI, createStandardSLOs } from './sli-monitor';
import { AlertManager, createStandardAlerts } from './alert-manager';
import { StackbiltCloudExporter } from './stackbilt-exporter';
import { Redactor } from './redact';

// Convenience functions for quick setup

/**
 * Create a complete monitoring setup for a service
 */
export function createMonitoring(config: {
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
}) {
  // Build a single Redactor instance — shared across Logger, Tracer,
  // and StackbiltCloudExporter so redaction is consistent and cheap.
  // Secure-by-default: redaction is enabled unless explicitly disabled.
  const redactor = new Redactor(config.redaction ?? {});

  // If stackbilt hosted backend is configured, use the unified exporter
  // for all three signal types (metrics + spans + logs).
  const stackbiltExporter = config.stackbilt
    ? new StackbiltCloudExporter({
        service: config.service,
        endpoint: config.stackbilt.endpoint,
        token: config.stackbilt.token,
        flushInterval: config.stackbilt.flushInterval,
        maxBatchSize: config.stackbilt.maxBatchSize,
        redactor,
      })
    : null;

  // Create logger
  const logger = createLogger({
    service: config.service,
    minLevel: config.minLogLevel || 'info',
    output: stackbiltExporter
      ? stackbiltExporter
      : config.analyticsEngine
        ? new CloudflareAnalyticsOutput(config.analyticsEngine, 'logs')
        : new JSONOutput(),
    redactor,
  });

  // Create metrics collector — prefer stackbilt exporter when configured
  const metricsExporter = stackbiltExporter
    ? stackbiltExporter
    : config.datadogApiKey
      ? new DatadogMetricsExporter(config.datadogApiKey)
      : config.analyticsEngine
        ? new CloudflareAnalyticsExporter(config.analyticsEngine, 'metrics')
        : new ConsoleExporter();

  const metrics = new MetricsCollector({
    service: config.service,
    flushInterval: config.stackbilt?.flushInterval ?? 30000,
    export: metricsExporter
  });

  // Create business metrics tracker
  const businessMetrics = new BusinessMetrics(metrics);

  // Create tracer — use stackbilt exporter when configured
  const tracer = config.enableTracing !== false
    ? new Tracer({
        service: config.service,
        sampling: config.tracingSampling ?? 1.0,
        export: stackbiltExporter
          ? stackbiltExporter
          : config.analyticsEngine
            ? new CloudflareTraceExporter(config.analyticsEngine, 'traces')
            : new ConsoleTraceExporter(),
        redactor,
      })
    : null;

  // Create error tracker
  const errorTracker = new InMemoryErrorTracker();

  // Create health checker
  const healthChecker = new HealthChecker({
    service: config.service,
    version: config.version,
    startTime: Date.now()
  });

  // Create health aggregator
  const healthAggregator = new HealthAggregator();
  healthAggregator.registerService(config.service, healthChecker, 1.0);

  // Create SLI monitor (if enabled)
  const sliMonitor = config.enableSLOs !== false ? new SLIMonitor(metrics) : null;
  if (sliMonitor) {
    // Register standard SLIs
    sliMonitor.registerSLI(new AvailabilitySLI(metrics, config.service));
    sliMonitor.registerSLI(new LatencySLI(metrics, config.service));
    sliMonitor.registerSLI(new ErrorRateSLI(metrics, config.service));

    // Register standard SLOs
    const standardSLOs = createStandardSLOs(config.service);
    standardSLOs.forEach(slo => sliMonitor.registerSLO(slo));
  }

  // Create alert manager (if enabled)
  const alertManager = config.enableAlerting !== false ? new AlertManager(
    metrics,
    {
      service: config.service,
      environment: config.environment || 'production',
      tenantId: config.tenantId
    }
  ) : null;

  if (alertManager) {
    // Register standard alert rules, filtering out SLI-backed metrics when
    // SLO monitoring is disabled — those rules would never fire (no data source).
    const standardAlerts = createStandardAlerts(config.service);
    const SLI_METRICS = new Set(['availability']);
    const activeAlerts = sliMonitor
      ? standardAlerts
      : standardAlerts.filter(r => !SLI_METRICS.has(r.condition.metric));
    activeAlerts.forEach(alert => alertManager.registerRule(alert));
  }

  return {
    logger,
    metrics,
    businessMetrics,
    tracer,
    errorTracker,
    healthChecker,
    healthAggregator,
    sliMonitor,
    alertManager
  };
}

/**
 * Create standard middleware stack for monitoring
 */
export function createMonitoringMiddleware(monitoring: {
  logger: Logger;
  metrics: MetricsCollector;
  tracer?: Tracer | null;
}) {
  const middleware: any[] = [];

  // Add request logging
  middleware.push(requestLogger(monitoring.logger));

  // Add metrics collection
  middleware.push(metricsMiddleware(monitoring.metrics));

  // Add tracing if available
  if (monitoring.tracer) {
    middleware.push(tracingMiddleware(monitoring.tracer));
  }

  return middleware;
}
