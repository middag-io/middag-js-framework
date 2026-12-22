/** One reader for every setting. A wrong one stops the service, and never shows its value. */
import type { StandardSchemaV1 } from "@standard-schema/spec";
/** Where settings come from. A source answers what it has, and says where each value was. */
export interface ConfigSource {
    /** "flag", "environment", "project file". */
    name: string;
    /** What it has. A key that is there wins even when the value is `null`, `false` or empty. */
    read(): ReadonlyMap<string, {
        value: unknown;
        place?: string;
    }>;
}
/** What `loadConfig` answers: the values, and where each one came from. */
export interface LoadedConfig<T> {
    /** What the schema gave back, frozen when it is a plain object. */
    values: T;
    /** Each name, in alphabetical order, with its origin and the ones it won over. No value. */
    explain(): readonly {
        name: string;
        origin: string;
        place?: string;
        overridden: readonly {
            origin: string;
            place?: string;
        }[];
    }[];
}
/**
 * Reads every source in order, turns the names in `secrets` into a `Secret`, and gives the
 * result to the schema. The first source that has a name wins, whatever the value is.
 */
export declare function loadConfig<S extends StandardSchemaV1>(options: {
    schema: S;
    /** The first one wins. */
    sources: readonly ConfigSource[];
    /** These names become `Secret` before the schema runs. */
    secrets?: readonly string[];
}): Promise<LoadedConfig<StandardSchemaV1.InferOutput<S>>>;
/**
 * A source made of a record, such as the environment already read. A key whose value is
 * `undefined` is not there; every other value is kept as it is.
 */
export declare function fromRecord(name: string, values: Readonly<Record<string, unknown>>): ConfigSource;
//# sourceMappingURL=config.d.ts.map