import type { Events, Listener } from "./events.js";
import type { HealthCheck, HealthStatus } from "./health.js";
/** One part of an application. */
export interface Module<Routes = unknown> {
    /** `snake_case`, and unique in the application. */
    name: string;
    /** The names of the modules that have to be there, and before this one. */
    requires?: readonly string[];
    routes?: readonly Routes[];
    listeners?: readonly Listener[];
    health?: readonly HealthCheck[];
}
/** An application that was accepted: its parts are in order and they fit. */
export interface Application<Routes = unknown> {
    /** A module comes after those it requires. */
    readonly modules: readonly Module<Routes>[];
    readonly routes: readonly Routes[];
    readonly events: Events;
    /** Nothing calls this by itself: it is for a command, or a closed route. */
    health(signal: AbortSignal): Promise<{
        status: HealthStatus;
        checks: Readonly<Record<string, HealthStatus>>;
    }>;
}
/**
 * Puts the modules in order, refuses a list that does not fit, and answers what to run.
 *
 * A module that has to **emit** an event, and not only listen to one, is given as a
 * function of the events of the application it is joining. Without that, a project would
 * have to make the application, then reach back into a module it had already made.
 */
export declare function createApplication<Routes = never>(options: {
    modules: readonly (Module<Routes> | ((events: Events) => Module<Routes>))[];
}): Application<Routes>;
//# sourceMappingURL=application.d.ts.map