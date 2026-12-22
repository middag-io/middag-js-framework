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
 * The list is still empty here: an application hands these events to a module while it is
 * making it, and only then knows what that module listens to. `ready()` is called once the
 * list is whole, and it is what reads it.
 *
 * Until then every emission is refused, loudly. It used to be read the first time
 * something was emitted, which meant an emission from a module being built read an empty
 * list, kept it, and left that application deaf to every event for the rest of its life,
 * with nothing said anywhere.
 */
export declare function eventsOf(listeners: readonly Listener[]): {
    events: Events;
    ready(): void;
};
//# sourceMappingURL=events.d.ts.map