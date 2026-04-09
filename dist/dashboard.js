/**
 * Dashboard aggregation utilities
 */
export class DashboardAggregator {
    services;
    errorTracker;
    constructor(services, errorTracker) {
        this.services = services;
        this.errorTracker = errorTracker;
    }
    /**
     * Collect dashboard data from all services
     */
    async collectDashboardData() {
        const timestamp = Date.now();
        const [services, alerts] = await Promise.all([
            this.collectServiceData(timestamp),
            this.collectAlerts()
        ]);
        // Aggregate workflow data from services
        const workflows = this.aggregateWorkflowData(services);
        return {
            timestamp,
            services,
            workflows,
            alerts,
            metrics: services.map(s => s.metrics).filter(Boolean)
        };
    }
    async collectServiceData(timestamp) {
        const promises = this.services.map(async (service) => {
            try {
                // Fetch health data
                const healthResponse = await fetch(service.healthEndpoint, {
                    signal: AbortSignal.timeout(5000)
                });
                if (!healthResponse.ok) {
                    throw new Error(`Health check failed: ${healthResponse.status}`);
                }
                const health = await healthResponse.json();
                // Fetch metrics if endpoint is available
                let metrics;
                if (service.metricsEndpoint) {
                    try {
                        const metricsResponse = await fetch(service.metricsEndpoint, {
                            signal: AbortSignal.timeout(5000)
                        });
                        if (metricsResponse.ok) {
                            metrics = await metricsResponse.json();
                        }
                    }
                    catch (error) {
                        console.error(`Failed to fetch metrics for ${service.name}:`, error);
                    }
                }
                // Get recent errors from error tracker
                const recentErrors = this.errorTracker
                    ? this.errorTracker.getRecentErrors(5)
                        .filter(e => e.context?.service === service.name)
                        .map(e => e.error)
                    : undefined;
                return {
                    name: service.name,
                    health,
                    metrics: metrics?.metrics || {
                        requestRate: 0,
                        errorRate: 0,
                        avgLatency: 0
                    },
                    recentErrors
                };
            }
            catch (error) {
                // Return degraded service status on error
                return {
                    name: service.name,
                    health: {
                        service: service.name,
                        status: 'unhealthy',
                        timestamp,
                        checks: [{
                                name: 'connectivity',
                                status: 'unhealthy',
                                message: error instanceof Error ? error.message : 'Connection failed',
                                timestamp
                            }]
                    },
                    metrics: {
                        requestRate: 0,
                        errorRate: 0,
                        avgLatency: 0
                    }
                };
            }
        });
        return Promise.all(promises);
    }
    aggregateWorkflowData(services) {
        // Find the gateway service which has workflow metrics
        const gatewayMetrics = services
            .find(s => s.name === 'gateway-orchestrator')
            ?.metrics;
        if (!gatewayMetrics?.workflows) {
            return {
                active: 0,
                completed: 0,
                failed: 0,
                averageDuration: 0,
                byStatus: {},
                topWorkflows: []
            };
        }
        return gatewayMetrics.workflows;
    }
    async collectAlerts() {
        const alerts = [];
        // Check error rates
        if (this.errorTracker) {
            const errorStats = this.errorTracker.getErrorStats();
            if (errorStats.recentRate > 10) {
                alerts.push({
                    id: 'high-error-rate',
                    level: 'critical',
                    service: 'platform',
                    message: `High error rate detected: ${errorStats.recentRate} errors/minute`,
                    timestamp: Date.now()
                });
            }
            // Check for specific error types
            Object.entries(errorStats.byType).forEach(([type, count]) => {
                if (count > 50) {
                    alerts.push({
                        id: `error-type-${type}`,
                        level: 'warning',
                        service: 'platform',
                        message: `Frequent ${type} errors: ${count} occurrences`,
                        timestamp: Date.now()
                    });
                }
            });
        }
        return alerts;
    }
}
/**
 * Create a dashboard endpoint
 */
export function createDashboardEndpoint(aggregator, options) {
    let cachedData = null;
    let cacheTimestamp = 0;
    const cacheDuration = options?.cacheDuration || 30000; // 30 seconds default
    return async (request) => {
        // Check authentication if required
        if (options?.requireAuth) {
            const authHeader = request.headers.get('Authorization');
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                    status: 401,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
        }
        // Check cache
        const now = Date.now();
        if (cachedData && now - cacheTimestamp < cacheDuration) {
            return new Response(JSON.stringify(cachedData), {
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': `public, max-age=${Math.floor(cacheDuration / 1000)}`
                }
            });
        }
        try {
            // Collect fresh data
            const data = await aggregator.collectDashboardData();
            // Update cache
            cachedData = data;
            cacheTimestamp = now;
            return new Response(JSON.stringify(data), {
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': `public, max-age=${Math.floor(cacheDuration / 1000)}`
                }
            });
        }
        catch (error) {
            return new Response(JSON.stringify({
                error: 'Failed to collect dashboard data',
                message: error instanceof Error ? error.message : 'Unknown error'
            }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' }
            });
        }
    };
}
/**
 * Create a simple HTML dashboard
 */
export function createHTMLDashboard() {
    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Monitoring Dashboard</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      margin: 0;
      padding: 20px;
      background: #f5f5f5;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
    }
    h1 {
      color: #333;
      margin-bottom: 30px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 20px;
      margin-bottom: 30px;
    }
    .card {
      background: white;
      border-radius: 8px;
      padding: 20px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .card h2 {
      margin-top: 0;
      color: #555;
      font-size: 18px;
    }
    .status {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 4px;
      font-size: 14px;
      font-weight: 500;
    }
    .status.healthy { background: #d4f4dd; color: #1e7e34; }
    .status.degraded { background: #fff3cd; color: #856404; }
    .status.unhealthy { background: #f8d7da; color: #721c24; }
    .metric {
      display: flex;
      justify-content: space-between;
      margin: 10px 0;
    }
    .metric-value {
      font-weight: 600;
      color: #333;
    }
    .alert {
      padding: 12px;
      margin: 10px 0;
      border-radius: 4px;
      border-left: 4px solid;
    }
    .alert.info { background: #d1ecf1; border-color: #17a2b8; }
    .alert.warning { background: #fff3cd; border-color: #ffc107; }
    .alert.critical { background: #f8d7da; border-color: #dc3545; }
    #loading {
      text-align: center;
      padding: 40px;
      color: #666;
    }
    #error {
      background: #f8d7da;
      color: #721c24;
      padding: 20px;
      border-radius: 4px;
      display: none;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>Monitoring Dashboard</h1>

    <div id="loading">Loading dashboard data...</div>
    <div id="error"></div>
    <div id="dashboard" style="display: none;">
      <div class="grid" id="services"></div>

      <div class="card">
        <h2>Workflow Statistics</h2>
        <div id="workflows"></div>
      </div>

      <div class="card">
        <h2>Active Alerts</h2>
        <div id="alerts"></div>
      </div>
    </div>
  </div>

  <script>
    async function fetchDashboard() {
      try {
        const response = await fetch('/dashboard/data');
        if (!response.ok) throw new Error(\`HTTP \${response.status}\`);

        const data = await response.json();
        renderDashboard(data);
      } catch (error) {
        showError(\`Failed to load dashboard: \${error.message}\`);
      }
    }

    function renderDashboard(data) {
      document.getElementById('loading').style.display = 'none';
      document.getElementById('dashboard').style.display = 'block';

      // Render services
      const servicesHtml = data.services.map(service => \`
        <div class="card">
          <h2>\${service.name}</h2>
          <div class="status \${service.health.status}">\${service.health.status}</div>
          <div class="metrics">
            <div class="metric">
              <span>Request Rate</span>
              <span class="metric-value">\${service.metrics.requestRate.toFixed(2)}/s</span>
            </div>
            <div class="metric">
              <span>Error Rate</span>
              <span class="metric-value">\${service.metrics.errorRate.toFixed(2)}/s</span>
            </div>
            <div class="metric">
              <span>Avg Latency</span>
              <span class="metric-value">\${service.metrics.avgLatency.toFixed(0)}ms</span>
            </div>
          </div>
        </div>
      \`).join('');
      document.getElementById('services').innerHTML = servicesHtml;

      // Render workflows
      const workflowsHtml = \`
        <div class="metric">
          <span>Active</span>
          <span class="metric-value">\${data.workflows.active}</span>
        </div>
        <div class="metric">
          <span>Completed</span>
          <span class="metric-value">\${data.workflows.completed}</span>
        </div>
        <div class="metric">
          <span>Failed</span>
          <span class="metric-value">\${data.workflows.failed}</span>
        </div>
        <div class="metric">
          <span>Average Duration</span>
          <span class="metric-value">\${(data.workflows.averageDuration / 1000).toFixed(1)}s</span>
        </div>
      \`;
      document.getElementById('workflows').innerHTML = workflowsHtml;

      // Render alerts
      const alertsHtml = data.alerts.length > 0
        ? data.alerts.map(alert => \`
            <div class="alert \${alert.level}">
              <strong>\${alert.service}:</strong> \${alert.message}
            </div>
          \`).join('')
        : '<p style="color: #666; margin: 0;">No active alerts</p>';
      document.getElementById('alerts').innerHTML = alertsHtml;
    }

    function showError(message) {
      document.getElementById('loading').style.display = 'none';
      document.getElementById('error').style.display = 'block';
      document.getElementById('error').textContent = message;
    }

    // Fetch dashboard data every 30 seconds
    fetchDashboard();
    setInterval(fetchDashboard, 30000);
  </script>
</body>
</html>
  `;
}
//# sourceMappingURL=dashboard.js.map