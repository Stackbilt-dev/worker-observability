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
  recentRate: number; // errors per minute
}

export class InMemoryErrorTracker implements ErrorTracker {
  private errors: Map<string, TrackedError> = new Map();
  private errorLog: { timestamp: number; errorId: string }[] = [];
  private readonly maxErrors = 1000;
  private readonly maxLogEntries = 10000;

  track(error: Error | ErrorDetails, context?: LogContext): void {
    const errorDetails = this.normalizeError(error);
    const errorId = this.generateErrorId(errorDetails);

    const existing = this.errors.get(errorId);
    if (existing) {
      existing.occurrences++;
      existing.lastSeen = Date.now();
    } else {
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

  getRecentErrors(limit: number = 50): TrackedError[] {
    return Array.from(this.errors.values())
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, limit);
  }

  getErrorStats(): ErrorStats {
    const now = Date.now();
    const oneMinuteAgo = now - 60000;

    const recentErrors = this.errorLog.filter(e => e.timestamp > oneMinuteAgo);
    const errorArray = Array.from(this.errors.values());

    const byType: Record<string, number> = {};
    const byService: Record<string, number> = {};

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

  clear(): void {
    this.errors.clear();
    this.errorLog = [];
  }

  private normalizeError(error: Error | ErrorDetails): ErrorDetails {
    if ('name' in error && error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
        type: error.constructor.name,
        cause: error.cause ? this.normalizeError(error.cause as Error) : undefined
      };
    }
    return error as ErrorDetails;
  }

  private generateErrorId(error: ErrorDetails): string {
    // Generate a consistent ID based on error properties
    const key = `${error.name}-${error.message}`;
    return btoa(key).replace(/[^a-zA-Z0-9]/g, '').substring(0, 16);
  }

  private cleanup(): void {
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
export async function withErrorTracking<T>(
  tracker: ErrorTracker,
  operation: () => Promise<T>,
  context?: LogContext
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    tracker.track(error as Error, context);
    throw error;
  }
}

// Error recovery strategies
export interface ErrorRecoveryStrategy {
  shouldRecover(error: Error): boolean;
  recover(error: Error): Promise<any>;
}

export class ExponentialBackoffStrategy implements ErrorRecoveryStrategy {
  private attempts = 0;

  constructor(
    private maxAttempts: number = 3,
    private initialDelay: number = 1000,
    private maxDelay: number = 30000,
    private backoffFactor: number = 2
  ) {}

  shouldRecover(error: Error): boolean {
    // Recover from transient errors
    const transientErrors = [
      'ETIMEDOUT',
      'ECONNRESET',
      'ENOTFOUND',
      'ECONNREFUSED',
      'NetworkError',
      'TimeoutError'
    ];

    const isTransient = transientErrors.some(e =>
      error.message.includes(e) || error.name === e
    );

    return isTransient && this.attempts < this.maxAttempts;
  }

  async recover(error: Error): Promise<any> {
    this.attempts++;

    const delay = Math.min(
      this.initialDelay * Math.pow(this.backoffFactor, this.attempts - 1),
      this.maxDelay
    );

    await new Promise(resolve => setTimeout(resolve, delay));

    return { retry: true, attempt: this.attempts };
  }

  reset(): void {
    this.attempts = 0;
  }
}

// Circuit breaker pattern
export class CircuitBreaker {
  private failures = 0;
  private successCount = 0;
  private lastFailureTime = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';

  constructor(
    private failureThreshold: number = 5,
    private resetTimeout: number = 60000,
    private successThreshold: number = 2
  ) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.lastFailureTime > this.resetTimeout) {
        this.state = 'half-open';
        this.successCount = 0;
      } else {
        throw new Error('Circuit breaker is open');
      }
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    this.failures = 0;

    if (this.state === 'half-open') {
      this.successCount++;
      if (this.successCount >= this.successThreshold) {
        this.state = 'closed';
      }
    }
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();

    if (this.failures >= this.failureThreshold) {
      this.state = 'open';
    }
  }

  getState(): string {
    return this.state;
  }

  reset(): void {
    this.failures = 0;
    this.successCount = 0;
    this.state = 'closed';
    this.lastFailureTime = 0;
  }
}

// Global error handler
export function createGlobalErrorHandler(
  tracker: ErrorTracker,
  logger?: (error: Error) => void
) {
  return (error: Error, context?: LogContext) => {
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
