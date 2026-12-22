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
 * The list is still empty here: an application hands these events to a module while it is
 * making it, and only then knows what that module listens to. `ready()` is called once the
 * list is whole, and it is what reads it.
 *
 * Until then every emission is refused, loudly. It used to be read the first time
 * something was emitted, which meant an emission from a module being built read an empty
 * list, kept it, and left that application deaf to every event for the rest of its life,
 * with nothing said anywhere.
 */
export function eventsOf(listeners: readonly Listener[]): { events: Events; ready(): void } {
  let byEvent: Map<string, Listener[]> | null = null;

  const ready = (): void => {
    byEvent = new Map<string, Listener[]>();
    for (const listener of listeners) {
      const already = byEvent.get(listener.event);
      if (already === undefined) byEvent.set(listener.event, [listener]);
      else already.push(listener);
    }
  };

  // Only ever called past the guard in `emit`, so the map is there by then.
  const listening = (name: string): readonly Listener[] =>
    (byEvent as Map<string, Listener[]>).get(name) ?? [];

  const events = Object.freeze({
    emit: async <P>(event: EventType<P>, payload: P, context: Context): Promise<void> => {
      if (byEvent === null) {
        throw new AppError({
          kind: "internal",
          code: "event_while_building",
          message: `An event was emitted while the application was being built: ${event.name}`,
        });
      }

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

  return { events, ready };
}
