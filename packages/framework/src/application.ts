/**
 * The parts of an application, put in order and checked before anything runs. A module is
 * made by a function that receives what it needs: that is the whole of dependency injection.
 */
import { AppError } from "./errors.js";
import { eventsOf } from "./events.js";
import type { Events, Listener } from "./events.js";
import { runHealth } from "./health.js";
import type { HealthCheck, HealthStatus } from "./health.js";

/** A module is named the way an event and a code are named. */
const NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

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

/** Everything that stops an application from starting says it the same way. */
function refuse(code: string, message: string): AppError {
  return new AppError({ kind: "not_configured", code, message });
}

function namesAreValid(modules: readonly Module<unknown>[]): void {
  const wrong = modules.filter((one) => !NAME.test(one.name)).map((one) => `"${one.name}"`);
  if (wrong.length > 0) {
    throw refuse("module_name_invalid", `A module is named in snake_case: ${wrong.join(", ")}`);
  }
}

function namesAreUnique(modules: readonly Module<unknown>[]): void {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { name } of modules) {
    if (seen.has(name)) twice.add(name);
    seen.add(name);
  }
  if (twice.size > 0) {
    throw refuse("module_repeated", `A module is named twice: ${[...twice].join(", ")}`);
  }
}

function requirementsAreThere(modules: readonly Module<unknown>[]): void {
  const there = new Set(modules.map((one) => one.name));
  const missing: string[] = [];
  for (const one of modules) {
    for (const need of one.requires ?? []) {
      if (!there.has(need)) missing.push(`${one.name} requires ${need}`);
    }
  }
  if (missing.length > 0) {
    throw refuse(
      "module_missing",
      `A module requires one that is not there: ${missing.join(", ")}`,
    );
  }
}

function checkNamesAreUnique(modules: readonly Module<unknown>[]): void {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const one of modules) {
    for (const check of one.health ?? []) {
      if (seen.has(check.name)) twice.add(check.name);
      seen.add(check.name);
    }
  }
  if (twice.size > 0) {
    throw refuse(
      "health_check_repeated",
      `A health check is named twice: ${[...twice].join(", ")}`,
    );
  }
}

/**
 * A module comes after what it requires, and otherwise where the list put it. Walking the
 * list in order, and each requirement before its module, is what makes it stable.
 */
function inOrder<Routes>(modules: readonly Module<Routes>[]): Module<Routes>[] {
  const byName = new Map(modules.map((one) => [one.name, one]));
  const done = new Set<string>();
  const path: string[] = [];
  const ordered: Module<Routes>[] = [];

  const visit = (one: Module<Routes>): void => {
    if (done.has(one.name)) return;
    const at = path.indexOf(one.name);
    if (at !== -1) {
      throw refuse(
        "module_circular",
        `Modules require each other: ${[...path.slice(at), one.name].join(" > ")}`,
      );
    }
    path.push(one.name);
    for (const need of one.requires ?? []) {
      // `requirementsAreThere` has already refused every name that nobody has, so there
      // is a module here. A branch for the other case would be one nothing can reach.
      visit(byName.get(need) as Module<Routes>);
    }
    path.pop();
    done.add(one.name);
    ordered.push(one);
  };

  for (const one of modules) visit(one);
  return ordered;
}

/**
 * A copy of a health check, frozen. Its name is the key of the answer of `health()`, so a
 * name that can be rewritten after the application was made is a report whose keys change
 * under whoever reads them.
 */
function heldCheck(check: HealthCheck): HealthCheck {
  return Object.freeze({ name: check.name, run: check.run.bind(check) });
}

/**
 * A copy of a module, with its lists frozen and what they hold held. Freezing the module
 * alone leaves what it holds open, and what it holds is what gets read. It is copied for
 * the same reason the actor of a context is: it belongs to who called.
 *
 * A route and a listener are already frozen by `route()` and by `on()`, the only ways to
 * make one. A health check is a plain object of the project, so it is held here.
 */
function kept<Routes>(one: Module<Routes>): Module<Routes> {
  // Spread first, so that a field a later release adds is carried and not dropped here.
  const copy: Module<Routes> = { ...one };
  if (one.requires !== undefined) copy.requires = Object.freeze([...one.requires]);
  if (one.routes !== undefined) copy.routes = Object.freeze([...one.routes]);
  if (one.listeners !== undefined) copy.listeners = Object.freeze([...one.listeners]);
  if (one.health !== undefined) copy.health = Object.freeze(one.health.map(heldCheck));
  return Object.freeze(copy);
}

/**
 * Puts the modules in order, refuses a list that does not fit, and answers what to run.
 *
 * A module that has to **emit** an event, and not only listen to one, is given as a
 * function of the events of the application it is joining. Without that, a project would
 * have to make the application, then reach back into a module it had already made.
 */
export function createApplication<Routes = never>(options: {
  modules: readonly (Module<Routes> | ((events: Events) => Module<Routes>))[];
}): Application<Routes> {
  // Filled once the modules are in order, and read by `ready()` below. Until then every
  // emission is refused: a module that emits while it is being made would otherwise read
  // an empty list and leave the application deaf.
  const listening: Listener[] = [];
  const { events, ready } = eventsOf(listening);
  const given = options.modules.map((one) => (typeof one === "function" ? one(events) : one));
  namesAreValid(given);
  namesAreUnique(given);
  requirementsAreThere(given);
  checkNamesAreUnique(given);

  const modules = inOrder(given);
  const routes = modules.flatMap((one) => [...(one.routes ?? [])]);
  // Held here too: this is the list `health()` runs, and it is read after the modules
  // were handed back to the project.
  const checks = modules.flatMap((one) => (one.health ?? []).map(heldCheck));
  listening.push(...modules.flatMap((one) => [...(one.listeners ?? [])]));
  ready();

  return Object.freeze({
    modules: Object.freeze(modules.map(kept)),
    routes: Object.freeze(routes),
    events,
    health: (signal: AbortSignal) => runHealth(checks, signal),
  });
}
