/**
 * Error tracking utilities
 */
export class InMemoryErrorTracker {
    errors = new Map();
    errorLog = [];
    maxErrors = 1000;
    maxLogEntries = 10000;
    track(error, context) {
        const errorDetails = this.normalizeError(error);
        const errorId = this.generateErrorId(errorDetails);
        const existing = this.errors.get(errorId);
        if (existing) {
            existing.occurrences++;
            existing.lastSeen = Date.now();
        }
        else {
            this.errors.set(errorId, {
                id: errorId,
                timestamp: Date.now(),
                error: errorDetails,
                context,
                occurrences: 1,
                firstSeen: Date.now(),
                lastSeen: Date.now()
            });
        }
        this.errorLog.push({ timestamp: Date.now(), errorId });
        // Cleanup old entries
        this.cleanup();
    }
    getRecentErrors(limit = 50) {
        return Array.from(this.errors.values())
            .sort((a, b) => b.lastSeen - a.lastSeen)
            .slice(0, limit);
    }
    getErrorStats() {
        const now = Date.now();
        const oneMinuteAgo = now - 60000;
        const recentErrors = this.errorLog.filter(e => e.timestamp > oneMinuteAgo);
        const errorArray = Array.from(this.errors.values());
        const byType = {};
        const byService = {};
        errorArray.forEach(tracked => {
            const type = tracked.error.type || tracked.error.name || 'Unknown';
            byType[type] = (byType[type] || 0) + tracked.occurrences;
            if (tracked.context?.workflowId) {
                const service = tracked.context.workflowId.split('-')[0] || 'Unknown';
                byService[service] = (byService[service] || 0) + tracked.occurrences;
            }
        });
        return {
            total: errorArray.reduce((sum, e) => sum + e.occurrences, 0),
            byType,
            byService,
            recentRate: recentErrors.length
        };
    }
    clear() {
        this.errors.clear();
        this.errorLog = [];
    }
    normalizeError(error) {
        if ('name' in error && error instanceof Error) {
            return {
                name: error.name,
                message: error.message,
                stack: error.stack,
                type: error.constructor.name,
                cause: error.cause ? this.normalizeError(error.cause) : undefined
            };
        }
        return error;
    }
    generateErrorId(error) {
        // Generate a consistent ID based on error properties
        const key = `${error.name}-${error.message}`;
        return btoa(key).replace(/[^a-zA-Z0-9]/g, '').substring(0, 16);
    }
    cleanup() {
        // Remove old log entries
        if (this.errorLog.length > this.maxLogEntries) {
            this.errorLog = this.errorLog.slice(-this.maxLogEntries);
        }
        // Remove old errors if we exceed the limit
        if (this.errors.size > this.maxErrors) {
            const sorted = Array.from(this.errors.entries())
                .sort(([, a], [, b]) => a.lastSeen - b.lastSeen);
            const toRemove = sorted.slice(0, sorted.length - this.maxErrors);
            toRemove.forEach(([id]) => this.errors.delete(id));
        }
    }
}
// Error boundary for async operations
export async function withErrorTracking(tracker, operation, context) {
    try {
        return await operation();
    }
    catch (error) {
        tracker.track(error, context);
        throw error;
    }
}
export class ExponentialBackoffStrategy {
    maxAttempts;
    initialDelay;
    maxDelay;
    backoffFactor;
    attempts = 0;
    constructor(maxAttempts = 3, initialDelay = 1000, maxDelay = 30000, backoffFactor = 2) {
        this.maxAttempts = maxAttempts;
        this.initialDelay = initialDelay;
        this.maxDelay = maxDelay;
        this.backoffFactor = backoffFactor;
    }
    shouldRecover(error) {
        // Recover from transient errors
        const transientErrors = [
            'ETIMEDOUT',
            'ECONNRESET',
            'ENOTFOUND',
            'ECONNREFUSED',
            'NetworkError',
            'TimeoutError'
        ];
        const isTransient = transientErrors.some(e => error.message.includes(e) || error.name === e);
        return isTransient && this.attempts < this.maxAttempts;
    }
    async recover(error) {
        this.attempts++;
        const delay = Math.min(this.initialDelay * Math.pow(this.backoffFactor, this.attempts - 1), this.maxDelay);
        await new Promise(resolve => setTimeout(resolve, delay));
        return { retry: true, attempt: this.attempts };
    }
    reset() {
        this.attempts = 0;
    }
}
// Circuit breaker pattern
export class CircuitBreaker {
    failureThreshold;
    resetTimeout;
    successThreshold;
    failures = 0;
    successCount = 0;
    lastFailureTime = 0;
    state = 'closed';
    constructor(failureThreshold = 5, resetTimeout = 60000, successThreshold = 2) {
        this.failureThreshold = failureThreshold;
        this.resetTimeout = resetTimeout;
        this.successThreshold = successThreshold;
    }
    async execute(operation) {
        if (this.state === 'open') {
            if (Date.now() - this.lastFailureTime > this.resetTimeout) {
                this.state = 'half-open';
                this.successCount = 0;
            }
            else {
                throw new Error('Circuit breaker is open');
            }
        }
        try {
            const result = await operation();
            this.onSuccess();
            return result;
        }
        catch (error) {
            this.onFailure();
            throw error;
        }
    }
    onSuccess() {
        this.failures = 0;
        if (this.state === 'half-open') {
            this.successCount++;
            if (this.successCount >= this.successThreshold) {
                this.state = 'closed';
            }
        }
    }
    onFailure() {
        this.failures++;
        this.lastFailureTime = Date.now();
        if (this.failures >= this.failureThreshold) {
            this.state = 'open';
        }
    }
    getState() {
        return this.state;
    }
    reset() {
        this.failures = 0;
        this.successCount = 0;
        this.state = 'closed';
        this.lastFailureTime = 0;
    }
}
// Global error handler
export function createGlobalErrorHandler(tracker, logger) {
    return (error, context) => {
        tracker.track(error, context);
        if (logger) {
            logger(error);
        }
        // Determine if error should be propagated
        const criticalErrors = [
            'OutOfMemoryError',
            'StackOverflowError',
            'SecurityError'
        ];
        const isCritical = criticalErrors.some(e => error.name === e);
        if (isCritical) {
            // For critical errors, log prominently
            console.error('CRITICAL ERROR:', error);
        }
    };
}
//# sourceMappingURL=errors.js.map