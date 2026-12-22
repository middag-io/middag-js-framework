/** What a route is, and the only way to make one. */
import type { Context } from "@middag-io/framework";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Context as HonoContext } from "hono";
/** The methods a route may answer. */
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** Who may enter. A function decides with the context, after who is asking is known. */
export type Access = "public" | "authenticated" | ((context: Context) => boolean | Promise<boolean>);
type Out<S> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : undefined;
/** Never real: it is what makes a route of ours impossible to write by hand. */
declare const routed: unique symbol;
/** A route. Only `route()` makes one, and it always says who may enter. */
export interface Route {
    readonly [routed]: true;
    readonly method: Method;
    readonly path: string;
    readonly access: Access;
}
/** What `run()` receives of the request. */
export interface Input {
    params: unknown;
    query: unknown;
    body: unknown;
    rawBody: Uint8Array | null;
}
/** What `route()` really builds, which only the adapter reads. */
export interface Made {
    readonly method: Method;
    readonly path: string;
    readonly access: Access;
    readonly params?: StandardSchemaV1;
    readonly query?: StandardSchemaV1;
    readonly body?: StandardSchemaV1;
    readonly raw?: true;
    run(input: Input, context: Context, c: HonoContext): Promise<unknown>;
}
/** Reads a route the way the adapter needs it. */
export declare function made(route: Route): Made;
/** One route of an application. Without `access` it does not compile. */
export declare function route<P extends StandardSchemaV1 | undefined = undefined, Q extends StandardSchemaV1 | undefined = undefined, B extends StandardSchemaV1 | undefined = undefined>(options: {
    method: Method;
    path: string;
    access: Access;
    params?: P;
    query?: Q;
    /** JSON only. */
    body?: B;
    /** Asks for `rawBody` with no schema. */
    raw?: true;
    run(input: {
        params: Out<P>;
        query: Out<Q>;
        body: Out<B>;
        rawBody: Uint8Array | null;
    }, context: Context, c: HonoContext): Promise<unknown>;
}): Route;
/** Answers with a status other than 200. What `run()` returns goes in `data`. */
export declare function reply(status: 200 | 201 | 202, data: unknown): unknown;
/** What `reply()` said, or `null` when `run()` answered something else. */
export declare function repliedOf(value: unknown): {
    status: 200 | 201 | 202;
    data: unknown;
} | null;
export {};
//# sourceMappingURL=route.d.ts.map