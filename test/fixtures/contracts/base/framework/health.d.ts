/** Whether the service can do its work, asked of each part and answered in three words. */
/** What a check answers. `unknown` is for what broke and for what did not answer in time. */
export type HealthStatus = "passed" | "failed" | "unknown";
/** One thing worth asking about: a database, a provider, a queue. */
export interface HealthCheck {
    /** Unique across the whole application. */
    name: string;
    run(signal: AbortSignal): Promise<HealthStatus>;
}
/** Runs every check together, each with its own limit, and says what the whole is. */
export declare function runHealth(checks: readonly HealthCheck[], signal: AbortSignal): Promise<{
    status: HealthStatus;
    checks: Readonly<Record<string, HealthStatus>>;
}>;
//# sourceMappingURL=health.d.ts.map