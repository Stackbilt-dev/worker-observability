/**
 * Structured logging utilities
 */
export class ConsoleOutput {
    write(entry) {
        const { level, message, timestamp, ...rest } = entry;
        const time = new Date(timestamp).toISOString();
        const color = this.getColor(level);
        console.log(`${color}[${time}] [${level.toUpperCase()}]${this.reset()} ${message}`, rest);
    }
    getColor(level) {
        const colors = {
            debug: '\x1b[36m', // cyan
            info: '\x1b[32m', // green
            warn: '\x1b[33m', // yellow
            error: '\x1b[31m', // red
            fatal: '\x1b[35m' // magenta
        };
        return colors[level] || '';
    }
    reset() {
        return '\x1b[0m';
    }
}
export class JSONOutput {
    write(entry) {
        console.log(JSON.stringify(entry));
    }
}
export class CloudflareAnalyticsOutput {
    analyticsEngine;
    dataset;
    constructor(analyticsEngine, dataset = 'logs') {
        this.analyticsEngine = analyticsEngine;
        this.dataset = dataset;
    }
    async write(entry) {
        try {
            await this.analyticsEngine.writeDataPoint({
                indexes: [entry.service, entry.level],
                blobs: [JSON.stringify(entry)],
                doubles: [entry.timestamp]
            });
        }
        catch (error) {
            console.error('Failed to write log to Analytics Engine:', error);
        }
    }
}
export class Logger {
    options;
    static levels = {
        debug: 0,
        info: 1,
        warn: 2,
        error: 3,
        fatal: 4
    };
    minLevelValue;
    output;
    redactor;
    constructor(options) {
        this.options = options;
        this.minLevelValue = Logger.levels[options.minLevel || 'info'];
        this.output = options.output || new JSONOutput();
        this.redactor = options.redactor ?? null;
    }
    debug(message, metadata) {
        this.log('debug', message, metadata);
    }
    info(message, metadata) {
        this.log('info', message, metadata);
    }
    warn(message, metadata) {
        this.log('warn', message, metadata);
    }
    error(message, error, metadata) {
        const errorDetails = this.extractErrorDetails(error);
        this.log('error', message, metadata, errorDetails);
    }
    fatal(message, error, metadata) {
        const errorDetails = this.extractErrorDetails(error);
        this.log('fatal', message, metadata, errorDetails);
    }
    child(context) {
        return new Logger({
            ...this.options,
            context: { ...this.options.context, ...context }
        });
    }
    log(level, message, metadata, error) {
        if (Logger.levels[level] < this.minLevelValue) {
            return;
        }
        const entry = {
            timestamp: Date.now(),
            level,
            service: this.options.service,
            message,
            context: this.options.context,
            error,
            metadata
        };
        // Redact metadata, context, and error details before handing off
        // to the output. The top-level `message` string is left untouched —
        // that's caller-controlled intent.
        const safe = this.redactor ? this.redactor.redact(entry) : entry;
        this.output.write(safe);
    }
    extractErrorDetails(error) {
        if (!error)
            return undefined;
        if ('name' in error && error instanceof Error) {
            return {
                name: error.name,
                message: error.message,
                stack: error.stack,
                cause: error.cause ? this.extractErrorDetails(error.cause) : undefined
            };
        }
        return error;
    }
}
// Helper function to create a logger instance
export function createLogger(options) {
    return new Logger(options);
}
// Request logger middleware
export function requestLogger(logger) {
    return async (request, next) => {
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
        }
        catch (error) {
            const duration = Date.now() - startTime;
            requestLogger.error('Request failed', error, {
                duration
            });
            throw error;
        }
    };
}
//# sourceMappingURL=logger.js.map