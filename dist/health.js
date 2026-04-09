/**
 * Health check utilities
 */
export class HealthChecker {
    context;
    timeout;
    checks = new Map();
    dependencies = new Map();
    constructor(context, timeout = 5000) {
        this.context = context;
        this.timeout = timeout;
    }
    /**
     * Register a custom health check
     */
    register(name, check) {
        this.checks.set(name, check);
    }
    /**
     * Register a dependency to check
     */
    registerDependency(config) {
        this.dependencies.set(config.name, config);
    }
    /**
     * Run all health checks
     */
    async check() {
        const startTime = Date.now();
        const checks = [];
        const dependencies = [];
        // Run custom checks
        const checkPromises = Array.from(this.checks.entries()).map(([name, checkFn]) => this.runCheck(name, checkFn));
        // Run dependency checks
        const depPromises = Array.from(this.dependencies.values()).map(dep => this.checkDependency(dep));
        // Wait for all checks with timeout
        const [checkResults, depResults] = await Promise.all([
            Promise.allSettled(checkPromises),
            Promise.allSettled(depPromises)
        ]);
        // Process check results
        for (const result of checkResults) {
            if (result.status === 'fulfilled') {
                checks.push(result.value);
            }
            else {
                checks.push({
                    name: 'unknown',
                    status: 'unhealthy',
                    message: `Check failed: ${result.reason}`,
                    timestamp: Date.now()
                });
            }
        }
        // Process dependency results
        for (const result of depResults) {
            if (result.status === 'fulfilled') {
                dependencies.push(result.value);
            }
        }
        // Calculate overall status
        const status = this.calculateOverallStatus(checks, dependencies);
        const uptime = Date.now() - this.context.startTime;
        return {
            service: this.context.service,
            status,
            version: this.context.version,
            uptime,
            timestamp: Date.now(),
            checks,
            dependencies: dependencies.length > 0 ? dependencies : undefined
        };
    }
    async runCheck(name, checkFn) {
        const startTime = Date.now();
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.timeout);
            const result = await Promise.race([
                checkFn(this.context),
                new Promise((_, reject) => {
                    controller.signal.addEventListener('abort', () => {
                        reject(new Error('Health check timeout'));
                    });
                })
            ]);
            clearTimeout(timeoutId);
            return {
                ...result,
                duration: Date.now() - startTime
            };
        }
        catch (error) {
            return {
                name,
                status: 'unhealthy',
                message: error instanceof Error ? error.message : 'Unknown error',
                duration: Date.now() - startTime,
                timestamp: Date.now()
            };
        }
    }
    async checkDependency(config) {
        const startTime = Date.now();
        try {
            let status = 'healthy';
            let message;
            switch (config.type) {
                case 'api':
                case 'service':
                    if (config.url) {
                        const response = await fetch(config.url, {
                            method: 'GET',
                            signal: AbortSignal.timeout(config.timeout || this.timeout)
                        });
                        if (!response.ok) {
                            status = 'unhealthy';
                            message = `HTTP ${response.status}: ${response.statusText}`;
                        }
                    }
                    break;
                case 'database':
                    // Database checks would be implemented based on the specific database
                    // For D1, we could run a simple query
                    break;
                case 'queue':
                case 'storage':
                    // These would be implemented based on the specific service
                    break;
            }
            return {
                name: config.name,
                type: config.type,
                status,
                message,
                latency: Date.now() - startTime
            };
        }
        catch (error) {
            return {
                name: config.name,
                type: config.type,
                status: 'unhealthy',
                message: error instanceof Error ? error.message : 'Unknown error',
                latency: Date.now() - startTime
            };
        }
    }
    calculateOverallStatus(checks, dependencies) {
        // If any check is unhealthy, service is unhealthy
        const hasUnhealthyCheck = checks.some(c => c.status === 'unhealthy');
        if (hasUnhealthyCheck)
            return 'unhealthy';
        // If any critical dependency is unhealthy, service is unhealthy
        const criticalDeps = Array.from(this.dependencies.values())
            .filter(d => d.critical !== false);
        const hasUnhealthyCriticalDep = dependencies
            .filter(d => criticalDeps.some(cd => cd.name === d.name))
            .some(d => d.status === 'unhealthy');
        if (hasUnhealthyCriticalDep)
            return 'unhealthy';
        // If any check or non-critical dependency is degraded, service is degraded
        const hasDegraded = checks.some(c => c.status === 'degraded') ||
            dependencies.some(d => d.status === 'degraded' || d.status === 'unhealthy');
        if (hasDegraded)
            return 'degraded';
        return 'healthy';
    }
}
/**
 * Enhanced Health Aggregator with composite scoring
 */
export class HealthAggregator {
    services = new Map();
    weights = new Map();
    /**
     * Register a service health checker
     */
    registerService(name, checker, weight = 1) {
        this.services.set(name, checker);
        this.weights.set(name, weight);
    }
    /**
     * Get aggregated health across all services
     */
    async getAggregatedHealth() {
        const serviceHealths = [];
        let totalScore = 0;
        let totalWeight = 0;
        // Collect health from all services
        const healthPromises = Array.from(this.services.entries()).map(async ([name, checker]) => {
            try {
                const health = await checker.check();
                const weight = this.weights.get(name) || 1;
                const score = this.calculateHealthScore(health.status);
                serviceHealths.push(health);
                totalScore += score * weight;
                totalWeight += weight;
                return { health, weight, score };
            }
            catch (error) {
                console.error(`Failed to get health for service ${name}:`, error);
                return null;
            }
        });
        const results = await Promise.allSettled(healthPromises);
        const successfulResults = results
            .filter((r) => r.status === 'fulfilled' && r.value !== null)
            .map(r => r.value);
        // Calculate overall score
        const overallScore = totalWeight > 0 ? totalScore / totalWeight : 0;
        const overallStatus = this.scoreToStatus(overallScore);
        // Calculate summary
        const summary = {
            healthy: serviceHealths.filter(h => h.status === 'healthy').length,
            degraded: serviceHealths.filter(h => h.status === 'degraded').length,
            unhealthy: serviceHealths.filter(h => h.status === 'unhealthy').length,
            total: serviceHealths.length
        };
        return {
            status: overallStatus,
            score: Math.round(overallScore * 100) / 100,
            services: serviceHealths,
            summary,
            timestamp: Date.now()
        };
    }
    /**
     * Get health for a specific service
     */
    async getServiceHealth(serviceName) {
        const checker = this.services.get(serviceName);
        if (!checker)
            return null;
        try {
            return await checker.check();
        }
        catch (error) {
            console.error(`Failed to get health for service ${serviceName}:`, error);
            return null;
        }
    }
    /**
     * Get composite health score for system readiness
     */
    async getReadinessScore() {
        const aggregated = await this.getAggregatedHealth();
        const requiredServices = Array.from(this.services.keys());
        const healthyServices = aggregated.services
            .filter(s => s.status === 'healthy')
            .map(s => s.service);
        const unhealthyServices = aggregated.services
            .filter(s => s.status === 'unhealthy')
            .map(s => s.service);
        // System is ready if overall score is > 0.7 and no critical services are unhealthy
        const ready = aggregated.score > 0.7 && unhealthyServices.length === 0;
        return {
            ready,
            score: aggregated.score,
            requiredServices,
            healthyServices,
            unhealthyServices
        };
    }
    calculateHealthScore(status) {
        switch (status) {
            case 'healthy': return 1.0;
            case 'degraded': return 0.5;
            case 'unhealthy': return 0.0;
            default: return 0.0;
        }
    }
    scoreToStatus(score) {
        if (score >= 0.8)
            return 'healthy';
        if (score >= 0.3)
            return 'degraded';
        return 'unhealthy';
    }
}
// Common health checks
export const commonChecks = {
    memory: async (context) => {
        // In Cloudflare Workers, we can't directly measure memory
        // But we can check if we're approaching limits by trying allocations
        try {
            // Try to allocate a small buffer as a proxy check
            const buffer = new ArrayBuffer(1024 * 1024); // 1MB
            return {
                name: 'memory',
                status: 'healthy',
                timestamp: Date.now(),
                details: {
                    test: 'allocation_success'
                }
            };
        }
        catch (error) {
            return {
                name: 'memory',
                status: 'unhealthy',
                message: 'Memory allocation failed',
                timestamp: Date.now()
            };
        }
    },
    database: (d1) => async (context) => {
        try {
            const startTime = Date.now();
            const result = await d1.prepare('SELECT 1').first();
            const latency = Date.now() - startTime;
            return {
                name: 'database',
                status: latency > 1000 ? 'degraded' : 'healthy',
                timestamp: Date.now(),
                details: {
                    latency,
                    connected: true
                }
            };
        }
        catch (error) {
            return {
                name: 'database',
                status: 'unhealthy',
                message: error instanceof Error ? error.message : 'Database check failed',
                timestamp: Date.now()
            };
        }
    },
    durableObject: (namespace, objectName) => async (context) => {
        try {
            const startTime = Date.now();
            const id = namespace.idFromName(objectName);
            const stub = namespace.get(id);
            const response = await stub.fetch(new Request('http://do/health'));
            const latency = Date.now() - startTime;
            if (!response.ok) {
                return {
                    name: `durable-object-${objectName}`,
                    status: 'unhealthy',
                    message: `DO returned ${response.status}`,
                    timestamp: Date.now()
                };
            }
            return {
                name: `durable-object-${objectName}`,
                status: latency > 2000 ? 'degraded' : 'healthy',
                timestamp: Date.now(),
                details: {
                    latency,
                    status: response.status
                }
            };
        }
        catch (error) {
            return {
                name: `durable-object-${objectName}`,
                status: 'unhealthy',
                message: error instanceof Error ? error.message : 'DO check failed',
                timestamp: Date.now()
            };
        }
    },
    serviceBinding: (service, serviceName) => async (context) => {
        try {
            const startTime = Date.now();
            const response = await service.fetch(new Request('http://service/health'));
            const latency = Date.now() - startTime;
            if (!response.ok) {
                return {
                    name: `service-${serviceName}`,
                    status: 'unhealthy',
                    message: `Service returned ${response.status}`,
                    timestamp: Date.now()
                };
            }
            const health = await response.json();
            return {
                name: `service-${serviceName}`,
                status: health.status === 'healthy' ? 'healthy' : 'degraded',
                timestamp: Date.now(),
                details: {
                    latency,
                    serviceStatus: health
                }
            };
        }
        catch (error) {
            return {
                name: `service-${serviceName}`,
                status: 'unhealthy',
                message: error instanceof Error ? error.message : 'Service check failed',
                timestamp: Date.now()
            };
        }
    }
};
// Health check endpoint factory
export function createHealthEndpoint(checker) {
    return async () => {
        const health = await checker.check();
        const statusCode = health.status === 'healthy' ? 200 :
            health.status === 'degraded' ? 503 : 503;
        return new Response(JSON.stringify(health), {
            status: statusCode,
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-cache'
            }
        });
    };
}
//# sourceMappingURL=health.js.map