/**
 * Alert Management System
 * Threshold-based alerting and incident management
 */
import type { AlertRule, AlertChannel, AlertIncident } from './types';
import type { MetricsCollector } from './metrics';
export interface AlertContext {
    service: string;
    environment: string;
    tenantId?: string;
    metadata?: Record<string, any>;
}
export declare class AlertManager {
    private metrics;
    private context;
    private evaluationInterval;
    /** Rolling window retained in cache. Defaults to 10 min — covers the longest standard alert duration. */
    private windowMs;
    private rules;
    private channels;
    private incidents;
    private evaluationTimer?;
    private metricCache;
    private readonly metricObserver;
    constructor(metrics: MetricsCollector, context: AlertContext, evaluationInterval?: number, // 1 minute
    /** Rolling window retained in cache. Defaults to 10 min — covers the longest standard alert duration. */
    windowMs?: number);
    /**
     * Feed incoming metric points into the evaluation cache, trimming to the rolling window.
     */
    private onMetricRecorded;
    /**
     * Register an alert rule
     */
    registerRule(rule: AlertRule): void;
    /**
     * Register an alert channel
     */
    registerChannel(channel: AlertChannel): void;
    /**
     * Start alert evaluation
     */
    private startEvaluation;
    /**
     * Stop alert evaluation
     */
    stop(): void;
    /**
     * Evaluate all alert rules
     */
    private evaluateRules;
    /**
     * Evaluate a single alert rule
     */
    private evaluateRule;
    /**
     * Get metric values for a time window
     */
    private getMetricValues;
    /**
     * Calculate aggregated value from metric points
     */
    private calculateValue;
    /**
     * Evaluate condition
     */
    private evaluateCondition;
    /**
     * Fire an alert
     */
    private fireAlert;
    /**
     * Resolve an alert
     */
    private resolveAlert;
    /**
     * Send alert notifications
     */
    private sendNotifications;
    /**
     * Send resolution notifications
     */
    private sendResolutionNotifications;
    /**
     * Send notification to a specific channel
     */
    private sendChannelNotification;
    /**
     * Send resolution notification to a specific channel
     */
    private sendChannelResolution;
    /**
     * Send webhook notification
     */
    private sendWebhookNotification;
    /**
     * Send webhook resolution
     */
    private sendWebhookResolution;
    /**
     * Send Slack notification
     */
    private sendSlackNotification;
    /**
     * Send Slack resolution
     */
    private sendSlackResolution;
    /**
     * Send email notification
     */
    private sendEmailNotification;
    /**
     * Send PagerDuty notification
     */
    private sendPagerDutyNotification;
    /**
     * Send PagerDuty resolution
     */
    private sendPagerDutyResolution;
    /**
     * Get current incidents
     */
    getIncidents(): AlertIncident[];
    /**
     * Get firing incidents
     */
    getFiringIncidents(): AlertIncident[];
    /**
     * Manual alert testing
     */
    testAlert(ruleId: string): Promise<void>;
}
export declare const createStandardAlerts: (service: string) => AlertRule[];
//# sourceMappingURL=alert-manager.d.ts.map