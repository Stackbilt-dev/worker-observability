/**
 * SLI/SLO Monitoring System
 * Service Level Indicators and Objectives tracking for production monitoring
 */
import type { SLI, SLO, SLOStatus } from './types';
import type { MetricsCollector } from './metrics';
export interface SLICalculator {
    name: string;
    calculate(timeWindow: {
        start: number;
        end: number;
    }): Promise<SLI>;
}
export declare class AvailabilitySLI implements SLICalculator {
    private metrics;
    private service;
    name: string;
    constructor(metrics: MetricsCollector, service: string);
    calculate(timeWindow: {
        start: number;
        end: number;
    }): Promise<SLI>;
}
export declare class LatencySLI implements SLICalculator {
    private metrics;
    private service;
    private threshold;
    name: string;
    constructor(metrics: MetricsCollector, service: string, threshold?: number);
    calculate(timeWindow: {
        start: number;
        end: number;
    }): Promise<SLI>;
}
export declare class ErrorRateSLI implements SLICalculator {
    private metrics;
    private service;
    private threshold;
    name: string;
    constructor(metrics: MetricsCollector, service: string, threshold?: number);
    calculate(timeWindow: {
        start: number;
        end: number;
    }): Promise<SLI>;
}
export declare class SLIMonitor {
    private metrics;
    private sliCalculators;
    private slos;
    private sliHistory;
    constructor(metrics: MetricsCollector);
    /**
     * Register an SLI calculator
     */
    registerSLI(calculator: SLICalculator): void;
    /**
     * Register an SLO
     */
    registerSLO(slo: SLO): void;
    /**
     * Calculate all SLIs for a given time window
     */
    calculateSLIs(timeWindow: {
        start: number;
        end: number;
    }): Promise<Map<string, SLI>>;
    /**
     * Get SLO status for all registered SLOs
     */
    getSLOStatus(): Promise<Map<string, SLOStatus>>;
    /**
     * Get SLI history for a specific SLI
     */
    getSLIHistory(sliName: string, limit?: number): SLI[];
    private calculateTimeWindow;
    private calculateSLIValue;
    private calculateErrorBudget;
    private determineSLOStatus;
    private recordSLIMetrics;
    private recordSLOMetrics;
}
export declare const createStandardSLOs: (service: string) => SLO[];
//# sourceMappingURL=sli-monitor.d.ts.map