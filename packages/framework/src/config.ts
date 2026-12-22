/** One reader for every setting. A wrong one stops the service, and never shows its value. */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { AppError } from "./errors.js";
import { isSecret, secret } from "./secret.js";

/** What a failure says. The message of the schema library is never kept, anywhere. */
const MESSAGE = "Service not configured";

/** Where settings come from. A source answers what it has, and says where each value was. */
export interface ConfigSource {
  /** "flag", "environment", "project file". */
  name: string;
  /** What it has. A key that is there wins even when the value is `null`, `false` or empty. */
  read(): ReadonlyMap<string, { value: unknown; place?: string }>;
}

/** What `loadConfig` answers: the values, and where each one came from. */
export interface LoadedConfig<T> {
  /**
   * What the schema gave back. A plain object is frozen, and so is every plain object and
   * every array inside it, as deep as they go: a setting that can be rewritten halfway
   * through a run is a setting that says one thing to the code that read it at the start
   * and another to the code that reads it later.
   *
   * Nothing else is touched. A `Secret`, a date, or whatever else a schema builds is left
   * as it is, because freezing one of those changes what it can do.
   */
  values: T;
  /** Each name, in alphabetical order, with its origin and the ones it won over. No value. */
  explain(): readonly {
    name: string;
    origin: string;
    place?: string;
    overridden: readonly { origin: string; place?: string }[];
  }[];
}

/** Where a value came from, with no value. */
type Origin = { origin: string; place?: string };

/** One name, as it was won. */
type Won = { value: unknown; origin: string; place?: string };

function originOf(name: string, place: string | undefined): Origin {
  return place === undefined ? { origin: name } : { origin: name, place };
}

/**
 * The one error of a wrong configuration. The paths are in alphabetical order and without
 * repetition, and there is no `cause`: what the schema library said could repeat a value.
 */
function refuse(names: readonly string[]): AppError {
  const fields = [...new Set(names)].sort();
  const kind = "not_configured" as const;
  const code = "config_invalid";
  if (fields.length === 0) return new AppError({ kind, code, message: MESSAGE });
  return new AppError({ kind, code, message: MESSAGE, fields });
}

function keyOf(segment: PropertyKey | StandardSchemaV1.PathSegment): string {
  return typeof segment === "object" ? String(segment.key) : String(segment);
}

/** The paths that are wrong. An issue with no path names nothing, and still refuses. */
function pathsOf(issues: readonly StandardSchemaV1.Issue[]): string[] {
  const paths: string[] = [];
  for (const issue of issues) {
    const path = issue.path;
    if (path === undefined || path.length === 0) continue;
    paths.push(path.map(keyOf).join("."));
  }
  return paths;
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Freezes the settings as deep as they are made of plain objects and arrays, and stops at
 * anything else. A `Secret`, a date or a map built by the schema is left alone: freezing
 * one of those takes away what it can do, and none of them is a bag of settings.
 *
 * It walks what it already saw, so a schema that answers something pointing at itself
 * ends instead of going round for ever.
 */
function held(value: unknown, seen: Set<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return value;
    seen.add(value);
    for (const item of value) held(item, seen);
    return Object.freeze(value);
  }
  if (!isPlainObject(value)) return value;
  const object = value as object;
  if (seen.has(object)) return object;
  seen.add(object);
  for (const item of Object.values(object)) held(item, seen);
  return Object.freeze(object);
}

/**
 * Reads every source in order, turns the names in `secrets` into a `Secret`, and gives the
 * result to the schema. The first source that has a name wins, whatever the value is.
 */
export async function loadConfig<S extends StandardSchemaV1>(options: {
  schema: S;
  /** The first one wins. */
  sources: readonly ConfigSource[];
  /** These names become `Secret` before the schema runs. */
  secrets?: readonly string[];
}): Promise<LoadedConfig<StandardSchemaV1.InferOutput<S>>> {
  const won = new Map<string, Won>();
  const lost = new Map<string, Origin[]>();

  for (const source of options.sources) {
    for (const [name, entry] of source.read()) {
      const from = originOf(source.name, entry.place);
      if (won.has(name)) {
        const already = lost.get(name);
        if (already === undefined) lost.set(name, [from]);
        else already.push(from);
        continue;
      }
      won.set(name, { ...from, value: entry.value });
    }
  }

  const notTexts: string[] = [];
  for (const name of options.secrets ?? []) {
    const entry = won.get(name);
    if (entry === undefined || isSecret(entry.value)) continue;
    if (typeof entry.value !== "string") {
      notTexts.push(name);
      continue;
    }
    entry.value = secret(entry.value);
  }
  if (notTexts.length > 0) throw refuse(notTexts);

  const input: Record<string, unknown> = {};
  for (const [name, entry] of won) input[name] = entry.value;

  const checked = await options.schema["~standard"].validate(input);
  if (checked.issues !== undefined) throw refuse(pathsOf(checked.issues));

  const values = checked.value as StandardSchemaV1.InferOutput<S>;
  const explanation = Object.freeze(
    [...won.entries()]
      .map(([name, entry]) =>
        Object.freeze({
          name,
          ...originOf(entry.origin, entry.place),
          overridden: Object.freeze([...(lost.get(name) ?? [])]),
        }),
      )
      // The names of a map are never equal, so two answers are enough.
      .sort((one, other) => (one.name < other.name ? -1 : 1)),
  );

  return {
    values: held(values, new Set()) as StandardSchemaV1.InferOutput<S>,
    explain: () => explanation,
  };
}

/**
 * A source made of a record, such as the environment already read. A key whose value is
 * `undefined` is not there; every other value is kept as it is.
 */
export function fromRecord(name: string, values: Readonly<Record<string, unknown>>): ConfigSource {
  const taken: readonly (readonly [string, unknown])[] = Object.freeze(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => Object.freeze([key, value] as const)),
  );
  return {
    name,
    // A new map each time, so that what who called does with it never reaches the source.
    read: () => new Map(taken.map(([key, value]) => [key, { value }])),
  };
}
