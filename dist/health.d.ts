/**
 * Health check utilities
 */
import type { HealthStatus, HealthCheck, ServiceHealth, DependencyConfig } from './types';
export interface HealthCheckContext {
    service: string;
    version?: string;
    startTime: number;
}
export type HealthCheckFunction = (context: HealthCheckContext) => Promise<HealthCheck>;
export declare class HealthChecker {
    private context;
    private timeout;
    private checks;
    private dependencies;
    constructor(context: HealthCheckContext, timeout?: number);
    /**
     * Register a custom health check
     */
    register(name: string, check: HealthCheckFunction): void;
    /**
     * Register a dependency to check
     */
    registerDependency(config: DependencyConfig): void;
    /**
     * Run all health checks
     */
    check(): Promise<ServiceHealth>;
    private runCheck;
    private checkDependency;
    private calculateOverallStatus;
}
/**
 * Enhanced Health Aggregator with composite scoring
 */
export declare class HealthAggregator {
    private services;
    private weights;
    /**
     * Register a service health checker
     */
    registerService(name: string, checker: HealthChecker, weight?: number): void;
    /**
     * Get aggregated health across all services
     */
    getAggregatedHealth(): Promise<{
        status: HealthStatus;
        score: number;
        services: ServiceHealth[];
        summary: {
            healthy: number;
            degraded: number;
            unhealthy: number;
            total: number;
        };
        timestamp: number;
    }>;
    /**
     * Get health for a specific service
     */
    getServiceHealth(serviceName: string): Promise<ServiceHealth | null>;
    /**
     * Get composite health score for system readiness
     */
    getReadinessScore(): Promise<{
        ready: boolean;
        score: number;
        requiredServices: string[];
        healthyServices: string[];
        unhealthyServices: string[];
    }>;
    private calculateHealthScore;
    private scoreToStatus;
}
export declare const commonChecks: {
    memory: (context: HealthCheckContext) => Promise<HealthCheck>;
    database: (d1: D1Database) => (context: HealthCheckContext) => Promise<HealthCheck>;
    durableObject: (namespace: DurableObjectNamespace, objectName: string) => (context: HealthCheckContext) => Promise<HealthCheck>;
    serviceBinding: (service: Fetcher, serviceName: string) => (context: HealthCheckContext) => Promise<HealthCheck>;
};
export declare function createHealthEndpoint(checker: HealthChecker): () => Promise<Response>;
//# sourceMappingURL=health.d.ts.map