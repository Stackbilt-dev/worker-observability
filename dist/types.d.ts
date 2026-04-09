/**
 * Monitoring types and interfaces
 */
export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';
export interface HealthCheck {
    name: string;
    status: HealthStatus;
    message?: string;
    duration?: number;
    timestamp: number;
    details?: Record<string, any>;
}
export interface ServiceHealth {
    service: string;
    status: HealthStatus;
    version?: string;
    uptime?: number;
    timestamp: number;
    checks: HealthCheck[];
    dependencies?: DependencyHealth[];
}
export interface DependencyHealth {
    name: string;
    type: 'database' | 'api' | 'service' | 'queue' | 'storage';
    status: HealthStatus;
    message?: string;
    latency?: number;
}
export interface MetricPoint {
    name: string;
    value: number;
    unit: MetricUnit;
    timestamp: number;
    tags?: Record<string, string>;
    type: MetricType;
}
export type MetricType = 'counter' | 'gauge' | 'histogram' | 'summary';
export type MetricUnit = 'count' | 'milliseconds' | 'seconds' | 'bytes' | 'percent' | 'requests' | 'dollars';
export interface MetricsSummary {
    service: string;
    period: {
        start: number;
        end: number;
    };
    metrics: {
        requests: {
            total: number;
            success: number;
            error: number;
            rate: number;
        };
        latency: {
            p50: number;
            p95: number;
            p99: number;
            avg: number;
        };
        errors: {
            total: number;
            rate: number;
            byType: Record<string, number>;
        };
    };
}
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';
export interface LogEntry {
    timestamp: number;
    level: LogLevel;
    service: string;
    message: string;
    context?: LogContext;
    error?: ErrorDetails;
    metadata?: Record<string, any>;
}
export interface LogContext {
    workflowId?: string;
    executionId?: string;
    stepId?: string;
    tenantId?: string;
    userId?: string;
    requestId?: string;
    traceId?: string;
    spanId?: string;
}
export interface ErrorDetails {
    name: string;
    message: string;
    stack?: string;
    code?: string;
    type?: string;
    cause?: ErrorDetails;
}
export interface TraceSpan {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    operationName: string;
    service: string;
    startTime: number;
    endTime?: number;
    duration?: number;
    status: SpanStatus;
    attributes?: Record<string, any>;
    events?: SpanEvent[];
    links?: SpanLink[];
}
export type SpanStatus = 'ok' | 'error' | 'cancelled';
export interface SpanEvent {
    name: string;
    timestamp: number;
    attributes?: Record<string, any>;
}
export interface SpanLink {
    traceId: string;
    spanId: string;
    attributes?: Record<string, any>;
}
export interface MonitoringConfig {
    service: string;
    version: string;
    environment: string;
    sampling?: {
        traces?: number;
        metrics?: number;
    };
    export?: {
        endpoint?: string;
        headers?: Record<string, string>;
        batchSize?: number;
        flushInterval?: number;
    };
    healthCheck?: {
        enabled: boolean;
        interval?: number;
        timeout?: number;
        dependencies?: DependencyConfig[];
    };
}
export interface DependencyConfig {
    name: string;
    type: DependencyHealth['type'];
    url?: string;
    timeout?: number;
    critical?: boolean;
}
export interface AnalyticsEvent {
    name: string;
    timestamp: number;
    properties?: Record<string, any>;
    userId?: string;
    sessionId?: string;
    context?: AnalyticsContext;
}
export interface AnalyticsContext {
    app?: {
        name: string;
        version: string;
    };
    device?: {
        type: string;
        model?: string;
    };
    location?: {
        country?: string;
        region?: string;
        city?: string;
    };
    referrer?: string;
    userAgent?: string;
}
export interface DashboardData {
    timestamp: number;
    services: ServiceDashboard[];
    workflows: WorkflowDashboard;
    alerts: Alert[];
    metrics: MetricsSummary[];
}
export interface ServiceDashboard {
    name: string;
    health: ServiceHealth;
    metrics: {
        requestRate: number;
        errorRate: number;
        avgLatency: number;
        activeConnections?: number;
    };
    recentErrors?: ErrorDetails[];
}
export interface WorkflowDashboard {
    active: number;
    completed: number;
    failed: number;
    averageDuration: number;
    byStatus: Record<string, number>;
    topWorkflows: {
        id: string;
        name: string;
        executions: number;
        successRate: number;
        avgDuration: number;
    }[];
}
export interface Alert {
    id: string;
    level: 'info' | 'warning' | 'critical';
    service: string;
    message: string;
    timestamp: number;
    resolved?: boolean;
    metadata?: Record<string, any>;
}
export interface SLI {
    name: string;
    description: string;
    query: string;
    unit: string;
    goodEvents: number;
    totalEvents: number;
    timestamp: number;
    tags?: Record<string, string>;
}
export interface SLO {
    id: string;
    name: string;
    description: string;
    sli: string;
    target: number;
    timeWindow: {
        type: 'rolling' | 'calendar';
        duration: number;
    };
    alerting: {
        errorBudget: number;
        channels: string[];
    };
    tags?: Record<string, string>;
}
export interface SLOStatus {
    slo: SLO;
    current: number;
    target: number;
    errorBudget: {
        total: number;
        consumed: number;
        remaining: number;
        percentage: number;
    };
    timeWindow: {
        start: number;
        end: number;
    };
    status: 'healthy' | 'warning' | 'critical';
    timestamp: number;
}
export interface AlertRule {
    id: string;
    name: string;
    description: string;
    condition: {
        metric: string;
        operator: 'gt' | 'lt' | 'gte' | 'lte' | 'eq' | 'ne';
        threshold: number;
        duration: number;
    };
    severity: 'info' | 'warning' | 'critical';
    channels: string[];
    tags?: Record<string, string>;
    enabled: boolean;
}
export interface AlertChannel {
    id: string;
    name: string;
    type: 'webhook' | 'email' | 'slack' | 'pagerduty';
    config: Record<string, any>;
    enabled: boolean;
}
export interface AlertIncident {
    id: string;
    rule: AlertRule;
    status: 'firing' | 'resolved';
    startTime: number;
    endTime?: number;
    value: number;
    message: string;
    metadata?: Record<string, any>;
}
/**
 * Configuration for the Redactor. Redaction is ENABLED by default with
 * a deny-list of common sensitive field name patterns (authorization,
 * cookie, token, secret, password, api key, session, etc.). Consumers
 * that forget to configure this still get safe-by-default behavior.
 *
 * See DEFAULT_REDACTION_PATTERNS in redact.ts for the full deny-list.
 */
export interface RedactionConfig {
    /**
     * Whether redaction is enabled. Default: true (secure by default).
     * Set explicitly to false to opt out — NOT RECOMMENDED in production.
     */
    enabled?: boolean;
    /**
     * Additional regex patterns matched against field names
     * (case-insensitive). Added to the defaults unless
     * `useDefaults: false` is set.
     */
    patterns?: RegExp[];
    /**
     * Keep-list patterns that OVERRIDE the deny-list. If a field name
     * matches any of these, it is NOT redacted even if it also matches
     * a deny-list pattern.
     *
     * Primary use case: the default deny-list matches any field
     * containing "email" (broad, GDPR-safe default) — the default
     * keep-list allows known-safe metadata fields like `email_verified`
     * and `email_template_id` through untouched. Consumers can extend
     * this with their own non-PII fields that happen to share a
     * sensitive-looking name.
     *
     * Added to the default keep-list unless `useDefaults: false` is set.
     */
    keepPatterns?: RegExp[];
    /**
     * Exact field names to redact (case-insensitive, regex-escaped).
     * Useful when a regex feels overkill for a one-off field.
     */
    fieldNames?: string[];
    /**
     * Replacement string used in place of redacted values.
     * Default: '[REDACTED]'.
     */
    replacement?: string;
    /**
     * Whether to include the default deny-list patterns.
     * Default: true. Set to false to use ONLY custom patterns.
     */
    useDefaults?: boolean;
    /**
     * Maximum recursion depth when traversing nested objects.
     * Prevents unbounded walks on cyclic structures.
     * Default: 10.
     */
    maxDepth?: number;
}
//# sourceMappingURL=types.d.ts.map