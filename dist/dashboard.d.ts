/**
 * Dashboard aggregation utilities
 */
import type { DashboardData } from './types';
import type { ErrorTracker } from './errors';
export interface DashboardService {
    name: string;
    healthEndpoint: string;
    metricsEndpoint?: string;
}
export declare class DashboardAggregator {
    private services;
    private errorTracker?;
    constructor(services: DashboardService[], errorTracker?: ErrorTracker | undefined);
    /**
     * Collect dashboard data from all services
     */
    collectDashboardData(): Promise<DashboardData>;
    private collectServiceData;
    private aggregateWorkflowData;
    private collectAlerts;
}
/**
 * Create a dashboard endpoint
 */
export declare function createDashboardEndpoint(aggregator: DashboardAggregator, options?: {
    cacheDuration?: number;
    requireAuth?: boolean;
}): (request: Request) => Promise<Response>;
/**
 * Create a simple HTML dashboard
 */
export declare function createHTMLDashboard(): string;
//# sourceMappingURL=dashboard.d.ts.map