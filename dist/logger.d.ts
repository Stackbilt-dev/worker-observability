/**
 * Structured logging utilities
 */
import type { LogLevel, LogEntry, LogContext, ErrorDetails } from './types';
import type { Redactor } from './redact';
export interface LoggerOptions {
    service: string;
    minLevel?: LogLevel;
    context?: LogContext;
    output?: LogOutput;
    /**
     * Optional Redactor applied to every log entry's metadata, context,
     * and error details before they reach the output. Typically passed
     * in via `createMonitoring({ redaction })` so that a single Redactor
     * instance is shared across Logger, Tracer, and the exporter.
     */
    redactor?: Redactor;
}
export interface LogOutput {
    write(entry: LogEntry): void | Promise<void>;
}
export declare class ConsoleOutput implements LogOutput {
    write(entry: LogEntry): void;
    private getColor;
    private reset;
}
export declare class JSONOutput implements LogOutput {
    write(entry: LogEntry): void;
}
export declare class CloudflareAnalyticsOutput implements LogOutput {
    private analyticsEngine;
    private dataset;
    constructor(analyticsEngine: AnalyticsEngineDataset, dataset?: string);
    write(entry: LogEntry): Promise<void>;
}
export declare class Logger {
    private options;
    private static levels;
    private minLevelValue;
    private output;
    private redactor;
    constructor(options: LoggerOptions);
    debug(message: string, metadata?: Record<string, any>): void;
    info(message: string, metadata?: Record<string, any>): void;
    warn(message: string, metadata?: Record<string, any>): void;
    error(message: string, error?: Error | ErrorDetails, metadata?: Record<string, any>): void;
    fatal(message: string, error?: Error | ErrorDetails, metadata?: Record<string, any>): void;
    child(context: Partial<LogContext>): Logger;
    private log;
    private extractErrorDetails;
}
export declare function createLogger(options: LoggerOptions): Logger;
export declare function requestLogger(logger: Logger): (request: Request, next: () => Promise<Response>) => Promise<Response>;
//# sourceMappingURL=logger.d.ts.map