import type { Actor, Application, Context, Ids, LoadedConfig, Logger } from "@middag-io/framework";
import type { Method, Route } from "./route.js";
/** Who is asking, as the application knows it. */
export interface Identity {
    actor: Actor;
    realActor?: Actor;
    customerRef: string | null;
    /** `web` for a session, `api` for a key. */
    origin: "web" | "api";
}
/** How a project says who is asking. It may need the same database as the modules. */
export type Authenticate = (request: Request, signal: AbortSignal) => Promise<Identity | null>;
/** What `build()` has to answer. An application adds whatever else it needs. */
export interface Built {
    application: Application<Route>;
    authenticate?: Authenticate;
}
export declare function createHttpApp<Bindings extends object, Config, App extends Built>(options: {
    config(bindings: Bindings): Promise<LoadedConfig<Config>>;
    build(config: Config, bindings: Bindings): Promise<App>;
    report?(error: unknown, context: Context): void;
    log: Logger;
    ids?: Ids;
    /** Read only when it is named here; ignored by default. */
    correlationHeader?: string;
    /** 1 MiB by default. */
    maxBodyBytes?: number;
    /** Called when the access of a route answered `false` to somebody already identified. */
    refused?(context: Context, route: {
        method: Method;
        path: string;
    }): void | Promise<void>;
}): {
    start(bindings: Bindings): Promise<App>;
    fetch(request: Request, bindings: Bindings, execution?: unknown): Promise<Response>;
};
//# sourceMappingURL=app.d.ts.map