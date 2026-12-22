/** One module reaches another through an event, and never through an import. */
import type { Context } from "./context.js";
/** An event, with the shape of what it carries written in its type and nowhere else. */
export interface EventType<P> {
    readonly name: string;
    /** Never set. It is what makes the payload of a listener the payload of the event. */
    readonly _payload?: P;
}
/** Names an event. The name is what travels; the type is what the compiler holds on to. */
export declare function defineEvent<P>(name: string): EventType<P>;
/** One module listening to one event. */
export interface Listener {
    event: string;
    run(payload: unknown, context: Context): Promise<void>;
}
/** Ties a function to an event, so that what it receives is what the event carries. */
export declare function on<P>(event: EventType<P>, run: (payload: P, context: Context) => Promise<void>): Listener;
/** Where an application says that something happened. */
export interface Events {
    /**
     * The listeners run one after the other, in the order of the modules. The first that
     * fails stops the others, and its error comes out of here.
     */
    emit<P>(event: EventType<P>, payload: P, context: Context): Promise<void>;
}
/**
 * Builds the events of an application from the listeners of its modules, in order.
 *
 * The list is read the first time something is emitted, and not here, so that an
 * application can hand these events to a module that it is still making. Nothing is
 * emitted while an application is being built.
 */
export declare function eventsOf(listeners: readonly Listener[]): Events;
//# sourceMappingURL=events.d.ts.map