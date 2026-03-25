/**
 * Structured logging utilities
 */

import type { LogLevel, LogEntry, LogContext, ErrorDetails } from './types';

export interface LoggerOptions {
  service: string;
  minLevel?: LogLevel;
  context?: LogContext;
  output?: LogOutput;
}

export interface LogOutput {
  write(entry: LogEntry): void | Promise<void>;
}

export class ConsoleOutput implements LogOutput {
  write(entry: LogEntry): void {
    const { level, message, timestamp, ...rest } = entry;
    const time = new Date(timestamp).toISOString();
    const color = this.getColor(level);

    console.log(
      `${color}[${time}] [${level.toUpperCase()}]${this.reset()} ${message}`,
      rest
    );
  }

  private getColor(level: LogLevel): string {
    const colors = {
      debug: '\x1b[36m', // cyan
      info: '\x1b[32m',  // green
      warn: '\x1b[33m',  // yellow
      error: '\x1b[31m', // red
      fatal: '\x1b[35m'  // magenta
    };
    return colors[level] || '';
  }

  private reset(): string {
    return '\x1b[0m';
  }
}

export class JSONOutput implements LogOutput {
  write(entry: LogEntry): void {
    console.log(JSON.stringify(entry));
  }
}

export class CloudflareAnalyticsOutput implements LogOutput {
  constructor(
    private analyticsEngine: AnalyticsEngineDataset,
    private dataset: string = 'logs'
  ) {}

  async write(entry: LogEntry): Promise<void> {
    try {
      await this.analyticsEngine.writeDataPoint({
        indexes: [entry.service, entry.level],
        blobs: [JSON.stringify(entry)],
        doubles: [entry.timestamp]
      });
    } catch (error) {
      console.error('Failed to write log to Analytics Engine:', error);
    }
  }
}

export class Logger {
  private static levels: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
    fatal: 4
  };

  private minLevelValue: number;
  private output: LogOutput;

  constructor(private options: LoggerOptions) {
    this.minLevelValue = Logger.levels[options.minLevel || 'info'];
    this.output = options.output || new JSONOutput();
  }

  debug(message: string, metadata?: Record<string, any>): void {
    this.log('debug', message, metadata);
  }

  info(message: string, metadata?: Record<string, any>): void {
    this.log('info', message, metadata);
  }

  warn(message: string, metadata?: Record<string, any>): void {
    this.log('warn', message, metadata);
  }

  error(message: string, error?: Error | ErrorDetails, metadata?: Record<string, any>): void {
    const errorDetails = this.extractErrorDetails(error);
    this.log('error', message, metadata, errorDetails);
  }

  fatal(message: string, error?: Error | ErrorDetails, metadata?: Record<string, any>): void {
    const errorDetails = this.extractErrorDetails(error);
    this.log('fatal', message, metadata, errorDetails);
  }

  child(context: Partial<LogContext>): Logger {
    return new Logger({
      ...this.options,
      context: { ...this.options.context, ...context }
    });
  }

  private log(
    level: LogLevel,
    message: string,
    metadata?: Record<string, any>,
    error?: ErrorDetails
  ): void {
    if (Logger.levels[level] < this.minLevelValue) {
      return;
    }

    const entry: LogEntry = {
      timestamp: Date.now(),
      level,
      service: this.options.service,
      message,
      context: this.options.context,
      error,
      metadata
    };

    this.output.write(entry);
  }

  private extractErrorDetails(error?: Error | ErrorDetails): ErrorDetails | undefined {
    if (!error) return undefined;

    if ('name' in error && error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
        cause: error.cause ? this.extractErrorDetails(error.cause as Error) : undefined
      };
    }

    return error as ErrorDetails;
  }
}

// Helper function to create a logger instance
export function createLogger(options: LoggerOptions): Logger {
  return new Logger(options);
}

// Request logger middleware
export function requestLogger(logger: Logger) {
  return async (request: Request, next: () => Promise<Response>): Promise<Response> => {
    const requestId = crypto.randomUUID();
    const startTime = Date.now();

    const requestLogger = logger.child({ requestId });

    requestLogger.info('Request started', {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries())
    });

    try {
      const response = await next();
      const duration = Date.now() - startTime;

      requestLogger.info('Request completed', {
        status: response.status,
        duration,
        headers: Object.fromEntries(response.headers.entries())
      });

      return response;
    } catch (error) {
      const duration = Date.now() - startTime;

      requestLogger.error('Request failed', error as Error, {
        duration
      });

      throw error;
    }
  };
}
