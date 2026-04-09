/**
 * SLI/SLO Monitoring System
 * Service Level Indicators and Objectives tracking for production monitoring
 */
export class AvailabilitySLI {
    metrics;
    service;
    name = 'availability';
    constructor(metrics, service) {
        this.metrics = metrics;
        this.service = service;
    }
    async calculate(timeWindow) {
        const summary = this.metrics.getSummary(timeWindow);
        const totalRequests = summary.metrics.requests.total;
        const successfulRequests = summary.metrics.requests.success;
        return {
            name: 'availability',
            description: 'Percentage of successful requests',
            query: `sum(rate(requests_success)) / sum(rate(requests_total))`,
            unit: 'percent',
            goodEvents: successfulRequests,
            totalEvents: totalRequests,
            timestamp: Date.now(),
            tags: {
                service: this.service
            }
        };
    }
}
export class LatencySLI {
    metrics;
    service;
    threshold;
    name = 'latency';
    constructor(metrics, service, threshold = 500 // ms
    ) {
        this.metrics = metrics;
        this.service = service;
        this.threshold = threshold;
    }
    async calculate(timeWindow) {
        const summary = this.metrics.getSummary(timeWindow);
        const p95Latency = summary.metrics.latency.p95;
        const totalRequests = summary.metrics.requests.total;
        // Good events are requests faster than threshold
        const goodEvents = p95Latency <= this.threshold ? totalRequests : 0;
        return {
            name: 'latency',
            description: `Percentage of requests faster than ${this.threshold}ms`,
            query: `histogram_quantile(0.95, rate(request_duration_bucket))`,
            unit: 'percent',
            goodEvents,
            totalEvents: totalRequests,
            timestamp: Date.now(),
            tags: {
                service: this.service,
                threshold: this.threshold.toString()
            }
        };
    }
}
export class ErrorRateSLI {
    metrics;
    service;
    threshold;
    name = 'error_rate';
    constructor(metrics, service, threshold = 1 // 1% error rate
    ) {
        this.metrics = metrics;
        this.service = service;
        this.threshold = threshold;
    }
    async calculate(timeWindow) {
        const summary = this.metrics.getSummary(timeWindow);
        const totalRequests = summary.metrics.requests.total;
        const errorRate = summary.metrics.errors.rate;
        // Good events are when error rate is below threshold
        const goodEvents = errorRate <= this.threshold ? totalRequests : 0;
        return {
            name: 'error_rate',
            description: `Error rate below ${this.threshold}%`,
            query: `rate(requests_error) / rate(requests_total)`,
            unit: 'percent',
            goodEvents,
            totalEvents: totalRequests,
            timestamp: Date.now(),
            tags: {
                service: this.service,
                threshold: this.threshold.toString()
            }
        };
    }
}
export class SLIMonitor {
    metrics;
    sliCalculators = new Map();
    slos = new Map();
    sliHistory = new Map();
    constructor(metrics) {
        this.metrics = metrics;
    }
    /**
     * Register an SLI calculator
     */
    registerSLI(calculator) {
        this.sliCalculators.set(calculator.name, calculator);
        this.sliHistory.set(calculator.name, []);
    }
    /**
     * Register an SLO
     */
    registerSLO(slo) {
        this.slos.set(slo.id, slo);
    }
    /**
     * Calculate all SLIs for a given time window
     */
    async calculateSLIs(timeWindow) {
        const results = new Map();
        const calculations = Array.from(this.sliCalculators.entries()).map(async ([name, calculator]) => {
            try {
                const sli = await calculator.calculate(timeWindow);
                results.set(name, sli);
                // Store in history
                const history = this.sliHistory.get(name) || [];
                history.push(sli);
                // Keep only last 1000 measurements
                if (history.length > 1000) {
                    history.shift();
                }
                this.sliHistory.set(name, history);
                // Record SLI as metrics
                this.recordSLIMetrics(sli);
            }
            catch (error) {
                console.error(`Failed to calculate SLI ${name}:`, error);
            }
        });
        await Promise.allSettled(calculations);
        return results;
    }
    /**
     * Get SLO status for all registered SLOs
     */
    async getSLOStatus() {
        const results = new Map();
        const now = Date.now();
        for (const [sloId, slo] of this.slos.entries()) {
            try {
                const timeWindow = this.calculateTimeWindow(slo, now);
                const slis = await this.calculateSLIs(timeWindow);
                const sli = slis.get(slo.sli);
                if (!sli) {
                    console.warn(`SLI ${slo.sli} not found for SLO ${sloId}`);
                    continue;
                }
                const current = this.calculateSLIValue(sli);
                const errorBudget = this.calculateErrorBudget(slo, current, timeWindow);
                const status = this.determineSLOStatus(slo, current, errorBudget);
                results.set(sloId, {
                    slo,
                    current,
                    target: slo.target,
                    errorBudget,
                    timeWindow,
                    status,
                    timestamp: now
                });
                // Record SLO metrics
                this.recordSLOMetrics(sloId, current, slo.target, status);
            }
            catch (error) {
                console.error(`Failed to calculate SLO status for ${sloId}:`, error);
            }
        }
        return results;
    }
    /**
     * Get SLI history for a specific SLI
     */
    getSLIHistory(sliName, limit = 100) {
        const history = this.sliHistory.get(sliName) || [];
        return history.slice(-limit);
    }
    calculateTimeWindow(slo, now) {
        const duration = slo.timeWindow.duration * 1000; // Convert to milliseconds
        if (slo.timeWindow.type === 'rolling') {
            return {
                start: now - duration,
                end: now
            };
        }
        else {
            // Calendar window - align to calendar boundaries
            const date = new Date(now);
            date.setHours(0, 0, 0, 0);
            return {
                start: date.getTime(),
                end: now
            };
        }
    }
    calculateSLIValue(sli) {
        if (sli.totalEvents === 0)
            return 100;
        return (sli.goodEvents / sli.totalEvents) * 100;
    }
    calculateErrorBudget(slo, current, timeWindow) {
        const total = 100 - slo.target; // Error budget is 100% - target
        const consumed = Math.max(0, total - (current - slo.target));
        const remaining = Math.max(0, total - consumed);
        const percentage = total > 0 ? (consumed / total) * 100 : 0;
        return {
            total,
            consumed,
            remaining,
            percentage
        };
    }
    determineSLOStatus(slo, current, errorBudget) {
        if (current < slo.target) {
            return 'critical';
        }
        if (errorBudget.percentage >= slo.alerting.errorBudget) {
            return 'warning';
        }
        return 'healthy';
    }
    recordSLIMetrics(sli) {
        const value = this.calculateSLIValue(sli);
        this.metrics.gauge(`sli.${sli.name}`, value, 'percent', sli.tags);
        this.metrics.gauge(`sli.${sli.name}.good_events`, sli.goodEvents, 'count', sli.tags);
        this.metrics.gauge(`sli.${sli.name}.total_events`, sli.totalEvents, 'count', sli.tags);
    }
    recordSLOMetrics(sloId, current, target, status) {
        const tags = { slo_id: sloId, status };
        this.metrics.gauge('slo.current', current, 'percent', tags);
        this.metrics.gauge('slo.target', target, 'percent', tags);
        this.metrics.gauge('slo.compliance', current >= target ? 1 : 0, 'count', tags);
    }
}
// Common SLO configurations
export const createStandardSLOs = (service) => [
    {
        id: `${service}-availability`,
        name: `${service} Availability`,
        description: `99.9% of requests to ${service} should succeed`,
        sli: 'availability',
        target: 99.9,
        timeWindow: {
            type: 'rolling',
            duration: 30 * 24 * 3600 // 30 days
        },
        alerting: {
            errorBudget: 50, // Alert when 50% of error budget is consumed
            channels: ['slack', 'email']
        },
        tags: {
            service,
            tier: 'production'
        }
    },
    {
        id: `${service}-latency`,
        name: `${service} Latency`,
        description: `95% of requests to ${service} should complete within 2s`,
        sli: 'latency',
        target: 95.0,
        timeWindow: {
            type: 'rolling',
            duration: 7 * 24 * 3600 // 7 days
        },
        alerting: {
            errorBudget: 75, // Alert when 75% of error budget is consumed
            channels: ['slack']
        },
        tags: {
            service,
            tier: 'production'
        }
    },
    {
        id: `${service}-error-rate`,
        name: `${service} Error Rate`,
        description: `Error rate for ${service} should be below 0.1%`,
        sli: 'error_rate',
        target: 99.9,
        timeWindow: {
            type: 'rolling',
            duration: 24 * 3600 // 24 hours
        },
        alerting: {
            errorBudget: 25, // Alert when 25% of error budget is consumed
            channels: ['slack', 'pagerduty']
        },
        tags: {
            service,
            tier: 'production'
        }
    }
];
//# sourceMappingURL=sli-monitor.js.map