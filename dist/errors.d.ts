/**
 * Error tracking utilities
 */
import type { ErrorDetails, LogContext } from './types';
export interface ErrorTracker {
    track(error: Error | ErrorDetails, context?: LogContext): void;
    getRecentErrors(limit?: number): TrackedError[];
    getErrorStats(): ErrorStats;
    clear(): void;
}
export interface TrackedError {
    id: string;
    timestamp: number;
    error: ErrorDetails;
    context?: LogContext;
    occurrences: number;
    firstSeen: number;
    lastSeen: number;
}
export interface ErrorStats {
    total: number;
    byType: Record<string, number>;
    byService: Record<string, number>;
    recentRate: number;
}
export declare class InMemoryErrorTracker implements ErrorTracker {
    private errors;
    private errorLog;
    private readonly maxErrors;
    private readonly maxLogEntries;
    track(error: Error | ErrorDetails, context?: LogContext): void;
    getRecentErrors(limit?: number): TrackedError[];
    getErrorStats(): ErrorStats;
    clear(): void;
    private normalizeError;
    private generateErrorId;
    private cleanup;
}
export declare function withErrorTracking<T>(tracker: ErrorTracker, operation: () => Promise<T>, context?: LogContext): Promise<T>;
export interface ErrorRecoveryStrategy {
    shouldRecover(error: Error): boolean;
    recover(error: Error): Promise<any>;
}
export declare class ExponentialBackoffStrategy implements ErrorRecoveryStrategy {
    private maxAttempts;
    private initialDelay;
    private maxDelay;
    private backoffFactor;
    private attempts;
    constructor(maxAttempts?: number, initialDelay?: number, maxDelay?: number, backoffFactor?: number);
    shouldRecover(error: Error): boolean;
    recover(error: Error): Promise<any>;
    reset(): void;
}
export declare class CircuitBreaker {
    private failureThreshold;
    private resetTimeout;
    private successThreshold;
    private failures;
    private successCount;
    private lastFailureTime;
    private state;
    constructor(failureThreshold?: number, resetTimeout?: number, successThreshold?: number);
    execute<T>(operation: () => Promise<T>): Promise<T>;
    private onSuccess;
    private onFailure;
    getState(): string;
    reset(): void;
}
export declare function createGlobalErrorHandler(tracker: ErrorTracker, logger?: (error: Error) => void): (error: Error, context?: LogContext) => void;
//# sourceMappingURL=errors.d.ts.map