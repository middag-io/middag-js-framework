import type { Logger } from "./log.js";
/** Who is acting. */
export interface Actor {
    type: "person" | "system" | "job";
    id: string;
}
/**
 * Where the request or the run began. A MINOR of the package may add a value, so a `switch`
 * over an `Origin` needs a default case.
 */
export type Origin = "web" | "api" | "cli" | "job" | "schedule" | "system";
/** What a request or a run carries. It is made once and never changes. */
export interface Context {
    /** New for each request or run. */
    requestId: string;
    /** The same in every system the fact goes through. For tracing only: no rule reads it. */
    correlationId: string;
    origin: Origin;
    actor: Actor | null;
    /** Who acts in the name of `actor`. Absent when nobody does. */
    realActor?: Actor;
    customerRef: string | null;
    /** Already carrying the request and the correlation. */
    log: Logger;
    signal: AbortSignal;
}
/**
 * The context of a job, a schedule, a command or a test. In a request, the adapter makes it.
 */
export declare function createContext(options: {
    requestId: string;
    /** The request itself, when nobody gives one. */
    correlationId?: string;
    origin: Origin;
    log: Logger;
    actor?: Actor | null;
    realActor?: Actor;
    customerRef?: string | null;
    signal?: AbortSignal;
}): Context;
//# sourceMappingURL=context.d.ts.map