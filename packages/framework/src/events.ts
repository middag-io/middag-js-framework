/** One module reaches another through an event, and never through an import. */
import type { Context } from "./context.js";
import { AppError } from "./errors.js";

/** An event, with the shape of what it carries written in its type and nowhere else. */
export interface EventType<P> {
  readonly name: string;
  /** Never set. It is what makes the payload of a listener the payload of the event. */
  readonly _payload?: P;
}

/** Names an event. The name is what travels; the type is what the compiler holds on to. */
export function defineEvent<P>(name: string): EventType<P> {
  return Object.freeze({ name });
}

/** One module listening to one event. */
export interface Listener {
  event: string;
  run(payload: unknown, context: Context): Promise<void>;
}

/** Ties a function to an event, so that what it receives is what the event carries. */
export function on<P>(
  event: EventType<P>,
  run: (payload: P, context: Context) => Promise<void>,
): Listener {
  return Object.freeze({
    event: event.name,
    run: (payload: unknown, context: Context) => run(payload as P, context),
  });
}

/** Where an application says that something happened. */
export interface Events {
  /**
   * The listeners run one after the other, in the order of the modules. The first that
   * fails stops the others, and its error comes out of here.
   */
  emit<P>(event: EventType<P>, payload: P, context: Context): Promise<void>;
}

/**
 * The events already being handled, for each context. It hangs on the context and not on
 * this module, so two requests at the same time never see each other's chain.
 */
const inFlight = new WeakMap<Context, readonly string[]>();

/**
 * Builds the events of an application from the listeners of its modules, in order.
 *
 * The list is read the first time something is emitted, and not here, so that an
 * application can hand these events to a module that it is still making. Nothing is
 * emitted while an application is being built.
 */
export function eventsOf(listeners: readonly Listener[]): Events {
  let byEvent: Map<string, Listener[]> | null = null;

  const listening = (name: string): readonly Listener[] => {
    if (byEvent === null) {
      byEvent = new Map<string, Listener[]>();
      for (const listener of listeners) {
        const already = byEvent.get(listener.event);
        if (already === undefined) byEvent.set(listener.event, [listener]);
        else already.push(listener);
      }
    }
    return byEvent.get(name) ?? [];
  };

  return Object.freeze({
    emit: async <P>(event: EventType<P>, payload: P, context: Context): Promise<void> => {
      const chain = inFlight.get(context) ?? [];
      if (chain.includes(event.name)) {
        throw new AppError({
          kind: "internal",
          code: "event_circular",
          message: `An event is handling itself: ${[...chain, event.name].join(" > ")}`,
        });
      }

      inFlight.set(context, [...chain, event.name]);
      try {
        for (const listener of listening(event.name)) {
          await listener.run(payload, context);
        }
      } finally {
        // Back to what it was, so that the same event again, afterwards, is not a circle.
        inFlight.set(context, chain);
      }
    },
  });
}
