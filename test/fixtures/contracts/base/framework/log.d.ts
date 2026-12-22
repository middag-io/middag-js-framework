/** The four levels of a line. */
export type LogLevel = "debug" | "info" | "warn" | "error";
/** Where an application writes what happened. */
export interface Logger {
    /** Writes one line. It never throws. */
    log(level: LogLevel, event: string, fields?: Record<string, unknown>): void;
    /** A logger that adds these fields to every line, and wins over a field of the same name. */
    with(fields: Record<string, unknown>): Logger;
}
/**
 * A logger. Each call of `createLogger` answers one that owes nothing to the others, so two
 * with different `hide` lists do not change each other.
 */
export declare function createLogger(options?: {
    /** `debug` writes nothing unless this is true. */
    debug?: boolean;
    /** Adds `time`, in UTC. Off on Cloudflare, which already writes it. */
    time?: boolean;
    /** Adds names that are never written. It never takes one away. */
    hide?: readonly string[];
    /** Where a line goes. The console, by default. */
    write?: (level: LogLevel, line: string) => void;
}): Logger;
//# sourceMappingURL=log.d.ts.map