/**
 * Alert Management System
 * Threshold-based alerting and incident management
 */

import type { AlertRule, AlertChannel, AlertIncident, MetricPoint } from './types';
import type { MetricsCollector } from './metrics';

export interface AlertContext {
  service: string;
  environment: string;
  tenantId?: string;
  metadata?: Record<string, any>;
}

export class AlertManager {
  private rules: Map<string, AlertRule> = new Map();
  private channels: Map<string, AlertChannel> = new Map();
  private incidents: Map<string, AlertIncident> = new Map();
  private evaluationTimer?: ReturnType<typeof setInterval>;
  private metricCache: Map<string, MetricPoint[]> = new Map();
  // Stored so we can unsubscribe cleanly in stop()
  private readonly metricObserver: (metric: MetricPoint) => void;

  constructor(
    private metrics: MetricsCollector,
    private context: AlertContext,
    private evaluationInterval: number = 60000, // 1 minute
    /** Rolling window retained in cache. Defaults to 10 min — covers the longest standard alert duration. */
    private windowMs: number = 600_000
  ) {
    this.metricObserver = (metric: MetricPoint) => this.onMetricRecorded(metric);
    this.metrics.addObserver(this.metricObserver);
    this.startEvaluation();
  }

  /**
   * Feed incoming metric points into the evaluation cache, trimming to the rolling window.
   */
  private onMetricRecorded(metric: MetricPoint): void {
    const points = this.metricCache.get(metric.name) ?? [];
    points.push(metric);
    const cutoff = Date.now() - this.windowMs;
    // Trim from the front — points arrive in chronological order
    let i = 0;
    while (i < points.length && points[i].timestamp < cutoff) i++;
    this.metricCache.set(metric.name, i > 0 ? points.slice(i) : points);
  }

  /**
   * Register an alert rule
   */
  registerRule(rule: AlertRule): void {
    this.rules.set(rule.id, rule);
  }

  /**
   * Register an alert channel
   */
  registerChannel(channel: AlertChannel): void {
    this.channels.set(channel.id, channel);
  }

  /**
   * Start alert evaluation
   */
  private startEvaluation(): void {
    this.evaluationTimer = setInterval(() => {
      this.evaluateRules().catch(console.error);
    }, this.evaluationInterval);
  }

  /**
   * Stop alert evaluation
   */
  stop(): void {
    if (this.evaluationTimer) {
      clearInterval(this.evaluationTimer);
      this.evaluationTimer = undefined;
    }
    this.metrics.removeObserver(this.metricObserver);
  }

  /**
   * Evaluate all alert rules
   */
  private async evaluateRules(): Promise<void> {
    const now = Date.now();

    for (const [ruleId, rule] of this.rules.entries()) {
      if (!rule.enabled) continue;

      try {
        const shouldAlert = await this.evaluateRule(rule, now);
        const existingIncident = this.incidents.get(ruleId);

        if (shouldAlert && !existingIncident) {
          // Fire new alert
          await this.fireAlert(rule, now);
        } else if (!shouldAlert && existingIncident && existingIncident.status === 'firing') {
          // Resolve existing alert
          await this.resolveAlert(ruleId, now);
        }
      } catch (error) {
        console.error(`Failed to evaluate rule ${ruleId}:`, error);
      }
    }
  }

  /**
   * Evaluate a single alert rule
   */
  private async evaluateRule(rule: AlertRule, now: number): Promise<boolean> {
    const startTime = now - (rule.condition.duration * 1000);
    const endTime = now;

    // Get metric values for the time window
    const values = await this.getMetricValues(rule.condition.metric, startTime, endTime);

    if (values.length === 0) return false;

    // Calculate the current value (could be average, max, min, etc.)
    const currentValue = this.calculateValue(values);

    // Evaluate condition
    return this.evaluateCondition(currentValue, rule.condition.operator, rule.condition.threshold);
  }

  /**
   * Get metric values for a time window
   */
  private async getMetricValues(metricName: string, startTime: number, endTime: number): Promise<number[]> {
    const cached = this.metricCache.get(metricName) ?? [];
    return cached
      .filter(m => m.timestamp >= startTime && m.timestamp <= endTime)
      .map(m => m.value);
  }

  /**
   * Calculate aggregated value from metric points
   */
  private calculateValue(values: number[]): number {
    if (values.length === 0) return 0;

    // For simplicity, we'll use average. In production, this could be configurable
    return values.reduce((sum, val) => sum + val, 0) / values.length;
  }

  /**
   * Evaluate condition
   */
  private evaluateCondition(value: number, operator: string, threshold: number): boolean {
    switch (operator) {
      case 'gt': return value > threshold;
      case 'gte': return value >= threshold;
      case 'lt': return value < threshold;
      case 'lte': return value <= threshold;
      case 'eq': return value === threshold;
      case 'ne': return value !== threshold;
      default: return false;
    }
  }

  /**
   * Fire an alert
   */
  private async fireAlert(rule: AlertRule, timestamp: number): Promise<void> {
    const incident: AlertIncident = {
      id: `${rule.id}-${timestamp}`,
      rule,
      status: 'firing',
      startTime: timestamp,
      value: 0, // Would be populated with actual metric value
      message: `Alert: ${rule.name} - ${rule.description}`,
      metadata: {
        service: this.context.service,
        environment: this.context.environment,
        tenantId: this.context.tenantId
      }
    };

    this.incidents.set(rule.id, incident);

    // Send notifications
    await this.sendNotifications(incident);

    // Record alert metric
    this.metrics.increment('alerts.fired', 1, {
      rule_id: rule.id,
      severity: rule.severity,
      service: this.context.service
    });

    console.log(`Alert fired: ${rule.name}`);
  }

  /**
   * Resolve an alert
   */
  private async resolveAlert(ruleId: string, timestamp: number): Promise<void> {
    const incident = this.incidents.get(ruleId);
    if (!incident) return;

    incident.status = 'resolved';
    incident.endTime = timestamp;

    // Send resolution notifications
    await this.sendResolutionNotifications(incident);

    // Record resolution metric
    this.metrics.increment('alerts.resolved', 1, {
      rule_id: ruleId,
      severity: incident.rule.severity,
      service: this.context.service,
      duration: String(timestamp - incident.startTime)
    });

    console.log(`Alert resolved: ${incident.rule.name}`);
  }

  /**
   * Send alert notifications
   */
  private async sendNotifications(incident: AlertIncident): Promise<void> {
    const notifications = incident.rule.channels.map(channelId => {
      const channel = this.channels.get(channelId);
      if (!channel || !channel.enabled) return Promise.resolve();

      return this.sendChannelNotification(channel, incident);
    });

    await Promise.allSettled(notifications);
  }

  /**
   * Send resolution notifications
   */
  private async sendResolutionNotifications(incident: AlertIncident): Promise<void> {
    const notifications = incident.rule.channels.map(channelId => {
      const channel = this.channels.get(channelId);
      if (!channel || !channel.enabled) return Promise.resolve();

      return this.sendChannelResolution(channel, incident);
    });

    await Promise.allSettled(notifications);
  }

  /**
   * Send notification to a specific channel
   */
  private async sendChannelNotification(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    try {
      switch (channel.type) {
        case 'webhook':
          await this.sendWebhookNotification(channel, incident);
          break;
        case 'slack':
          await this.sendSlackNotification(channel, incident);
          break;
        case 'email':
          await this.sendEmailNotification(channel, incident);
          break;
        case 'pagerduty':
          await this.sendPagerDutyNotification(channel, incident);
          break;
        default:
          console.warn(`Unknown channel type: ${channel.type}`);
      }
    } catch (error) {
      console.error(`Failed to send notification to ${channel.name}:`, error);
    }
  }

  /**
   * Send resolution notification to a specific channel
   */
  private async sendChannelResolution(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    try {
      const duration = incident.endTime ? incident.endTime - incident.startTime : 0;
      const resolutionPayload = {
        ...incident,
        resolved: true,
        duration,
        message: `RESOLVED: ${incident.rule.name} - Duration: ${Math.round(duration / 1000)}s`
      };

      switch (channel.type) {
        case 'webhook':
          await this.sendWebhookResolution(channel, resolutionPayload);
          break;
        case 'slack':
          await this.sendSlackResolution(channel, resolutionPayload);
          break;
        case 'pagerduty':
          await this.sendPagerDutyResolution(channel, resolutionPayload);
          break;
        // Email typically doesn't need resolution notifications
      }
    } catch (error) {
      console.error(`Failed to send resolution to ${channel.name}:`, error);
    }
  }

  /**
   * Send webhook notification
   */
  private async sendWebhookNotification(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    const payload = {
      alert: {
        id: incident.id,
        name: incident.rule.name,
        description: incident.rule.description,
        severity: incident.rule.severity,
        timestamp: incident.startTime,
        value: incident.value,
        service: this.context.service,
        environment: this.context.environment,
        tenantId: this.context.tenantId,
        metadata: incident.metadata
      }
    };

    await fetch(channel.config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...channel.config.headers
      },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Send webhook resolution
   */
  private async sendWebhookResolution(channel: AlertChannel, payload: any): Promise<void> {
    await fetch(channel.config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...channel.config.headers
      },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Send Slack notification
   */
  private async sendSlackNotification(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    const color = incident.rule.severity === 'critical' ? 'danger' :
                  incident.rule.severity === 'warning' ? 'warning' : 'good';

    const payload = {
      attachments: [{
        color,
        title: incident.rule.name,
        text: incident.rule.description,
        fields: [
          { title: 'Severity', value: incident.rule.severity, short: true },
          { title: 'Service', value: this.context.service, short: true },
          { title: 'Environment', value: this.context.environment, short: true },
          { title: 'Value', value: incident.value.toString(), short: true }
        ],
        timestamp: Math.floor(incident.startTime / 1000)
      }]
    };

    await fetch(channel.config.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Send Slack resolution
   */
  private async sendSlackResolution(channel: AlertChannel, payload: any): Promise<void> {
    const slackPayload = {
      attachments: [{
        color: 'good',
        title: `RESOLVED: ${payload.rule.name}`,
        text: `Alert resolved after ${Math.round(payload.duration / 1000)}s`,
        timestamp: Math.floor((payload.endTime || Date.now()) / 1000)
      }]
    };

    await fetch(channel.config.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackPayload)
    });
  }

  /**
   * Send email notification
   */
  private async sendEmailNotification(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    // Email implementation would depend on the email service being used
    console.log(`Email alert sent to ${channel.config.to}: ${incident.rule.name}`);
  }

  /**
   * Send PagerDuty notification
   */
  private async sendPagerDutyNotification(channel: AlertChannel, incident: AlertIncident): Promise<void> {
    const payload = {
      routing_key: channel.config.integration_key,
      event_action: 'trigger',
      dedup_key: incident.id,
      payload: {
        summary: `${incident.rule.name}: ${incident.rule.description}`,
        severity: incident.rule.severity,
        source: this.context.service,
        component: this.context.service,
        group: this.context.environment,
        class: 'monitoring',
        custom_details: {
          value: incident.value,
          tenantId: this.context.tenantId,
          metadata: incident.metadata
        }
      }
    };

    await fetch('https://events.pagerduty.com/v2/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  /**
   * Send PagerDuty resolution
   */
  private async sendPagerDutyResolution(channel: AlertChannel, payload: any): Promise<void> {
    const pdPayload = {
      routing_key: channel.config.integration_key,
      event_action: 'resolve',
      dedup_key: payload.id
    };

    await fetch('https://events.pagerduty.com/v2/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pdPayload)
    });
  }

  /**
   * Get current incidents
   */
  getIncidents(): AlertIncident[] {
    return Array.from(this.incidents.values());
  }

  /**
   * Get firing incidents
   */
  getFiringIncidents(): AlertIncident[] {
    return Array.from(this.incidents.values()).filter(i => i.status === 'firing');
  }

  /**
   * Manual alert testing
   */
  async testAlert(ruleId: string): Promise<void> {
    const rule = this.rules.get(ruleId);
    if (!rule) {
      throw new Error(`Rule ${ruleId} not found`);
    }

    await this.fireAlert(rule, Date.now());
  }
}

// Common alert rules
export const createStandardAlerts = (service: string): AlertRule[] => [
  {
    id: `${service}-high-error-rate`,
    name: `${service} High Error Rate`,
    description: 'Error rate above 5% for 5 minutes',
    condition: {
      metric: 'error_rate',
      operator: 'gt',
      threshold: 5,
      duration: 300 // 5 minutes
    },
    severity: 'critical',
    channels: ['slack', 'pagerduty'],
    enabled: true,
    tags: { service }
  },
  {
    id: `${service}-high-latency`,
    name: `${service} High Latency`,
    description: 'P95 latency above 2s for 3 minutes',
    condition: {
      metric: 'latency_p95',
      operator: 'gt',
      threshold: 2000,
      duration: 180 // 3 minutes
    },
    severity: 'warning',
    channels: ['slack'],
    enabled: true,
    tags: { service }
  },
  {
    id: `${service}-low-availability`,
    name: `${service} Low Availability`,
    description: 'Availability below 99% for 2 minutes',
    condition: {
      metric: 'availability',
      operator: 'lt',
      threshold: 99,
      duration: 120 // 2 minutes
    },
    severity: 'critical',
    channels: ['slack', 'pagerduty', 'email'],
    enabled: true,
    tags: { service }
  },
  {
    id: `${service}-workflow-failures`,
    name: `${service} Workflow Failures`,
    description: 'More than 10 workflow failures in 10 minutes',
    condition: {
      metric: 'workflow_failures',
      operator: 'gt',
      threshold: 10,
      duration: 600 // 10 minutes
    },
    severity: 'warning',
    channels: ['slack'],
    enabled: true,
    tags: { service }
  }
];
