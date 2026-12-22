import type { StandardSchemaV1 } from "@standard-schema/spec";
import { expect, test } from "vitest";
import { z } from "zod";
// By name, so that `exports` of the package is proved. It reads `dist/`.
import { loadConfig as builtLoadConfig } from "@middag-io/framework";
import type { AppError } from "../src/errors.js";
import { isAppError } from "../src/errors.js";
import { fromRecord, loadConfig } from "../src/config.js";
import type { ConfigSource } from "../src/config.js";
import { isSecret, secret } from "../src/secret.js";

/** The error that `loadConfig` throws, or the test fails here and not three lines later. */
async function refusedBy(load: Promise<unknown>): Promise<AppError> {
  try {
    await load;
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("loadConfig answered where it had to refuse");
}

/** Everything the error could carry a value in, as one text. */
function everywhere(error: AppError): string {
  return [
    String(error),
    error.message,
    JSON.stringify(error),
    JSON.stringify(error.toJSON()),
    error.stack ?? "",
    String(error.cause),
    JSON.stringify(error.cause) ?? "",
    JSON.stringify(error.fields),
  ].join(" | ");
}

test("the first source wins, and only what is missing lets the second one win", async () => {
  const schema = z.object({
    nothing: z.null(),
    no: z.literal(false),
    empty: z.literal(""),
    list: z.array(z.string()),
    map: z.object({}),
    absent: z.string(),
    undefined: z.string(),
  });
  const first = fromRecord("flag", {
    nothing: null,
    no: false,
    empty: "",
    list: [],
    map: {},
    // `absent` is not here at all, and `undefined` is here with no value.
    undefined: undefined,
  });
  const second = fromRecord("environment", {
    nothing: "from the environment",
    no: "from the environment",
    empty: "from the environment",
    list: "from the environment",
    map: "from the environment",
    absent: "from the environment",
    undefined: "from the environment",
  });

  const loaded = await loadConfig({ schema, sources: [first, second] });

  expect(loaded.values).toEqual({
    nothing: null,
    no: false,
    empty: "",
    list: [],
    map: {},
    absent: "from the environment",
    undefined: "from the environment",
  });
});

test("explain says who won, over whom, and where, and carries no value", async () => {
  const file: ConfigSource = {
    name: "project file",
    read: () =>
      new Map([
        ["port", { value: 8080, place: "middag.config.ts:12" }],
        ["name", { value: "billing", place: "middag.config.ts:3" }],
      ]),
  };
  const environment: ConfigSource = {
    name: "environment",
    read: () =>
      new Map([
        ["port", { value: 9090, place: "PORT" }],
        ["debug", { value: true }],
      ]),
  };
  const flag: ConfigSource = {
    name: "flag",
    read: () => new Map([["port", { value: 7070, place: "--port" }]]),
  };

  const loaded = await loadConfig({
    schema: z.object({ port: z.number(), name: z.string(), debug: z.boolean() }),
    sources: [file, environment, flag],
  });

  // In alphabetical order, and the one that won first.
  expect(loaded.explain()).toEqual([
    { name: "debug", origin: "environment", overridden: [] },
    { name: "name", origin: "project file", place: "middag.config.ts:3", overridden: [] },
    {
      name: "port",
      origin: "project file",
      place: "middag.config.ts:12",
      overridden: [
        { origin: "environment", place: "PORT" },
        { origin: "flag", place: "--port" },
      ],
    },
  ]);
  const written = JSON.stringify(loaded.explain());
  for (const value of ["8080", "9090", "7070", "billing", "true"]) {
    expect(written, `explain carried ${value}`).not.toContain(value);
  }
  expect("place" in loaded.explain()[0]!).toBe(false);
});

test("two wrong settings give the two names, and no value anywhere", async () => {
  const schema = z.object({ zeta: z.number(), alpha: z.number(), middle: z.string() });
  const source = fromRecord("environment", {
    zeta: "WRONG-2",
    alpha: "WRONG-1",
    middle: "right",
  });

  const error = await refusedBy(loadConfig({ schema, sources: [source] }));

  expect(error.kind).toBe("not_configured");
  expect(error.code).toBe("config_invalid");
  expect(error.message).toBe("Service not configured");
  expect(error.fields).toEqual(["alpha", "zeta"]);
  expect(error.cause).toBeUndefined();
  expect(everywhere(error)).not.toContain("WRONG-1");
  expect(everywhere(error)).not.toContain("WRONG-2");
});

test("the message of the schema library is not kept, even when it repeats the value", async () => {
  // A library is free to put the value it received in its message. zod does not; this one does,
  // and it is the case that matters.
  const shouting: StandardSchemaV1<unknown, { alpha: string }> = {
    "~standard": {
      version: 1,
      vendor: "a library that repeats the value",
      validate: (value: unknown) => ({
        issues: [
          { message: `the value ${JSON.stringify(value)} is wrong`, path: ["alpha"] },
          { message: `and ${JSON.stringify(value)} again`, path: [{ key: "nested" }, { key: 0 }] },
        ],
      }),
    },
  };

  const error = await refusedBy(
    loadConfig({
      schema: shouting,
      sources: [fromRecord("environment", { alpha: "WRONG-1" })],
    }),
  );

  expect(error.fields).toEqual(["alpha", "nested.0"]);
  expect(everywhere(error)).not.toContain("WRONG-1");
  expect(everywhere(error)).not.toContain("is wrong");
});

test("an issue with no path still refuses, and names what it can", async () => {
  const rootOnly: StandardSchemaV1<unknown, unknown> = {
    "~standard": {
      version: 1,
      vendor: "hand",
      validate: () => ({ issues: [{ message: "the whole of it is wrong" }] }),
    },
  };
  const error = await refusedBy(
    loadConfig({ schema: rootOnly, sources: [fromRecord("environment", {})] }),
  );
  expect(error.code).toBe("config_invalid");
  expect("fields" in error).toBe(false);
});

test("a schema of another library answers, synchronous and asynchronous", async () => {
  const value = { alpha: "right" };
  const sync: StandardSchemaV1<unknown, { alpha: string }> = {
    "~standard": { version: 1, vendor: "hand", validate: () => ({ value }) },
  };
  const slow: StandardSchemaV1<unknown, { alpha: string }> = {
    "~standard": {
      version: 1,
      vendor: "hand, in its own time",
      validate: () => Promise.resolve({ value }),
    },
  };
  const slowAndWrong: StandardSchemaV1<unknown, { alpha: string }> = {
    "~standard": {
      version: 1,
      vendor: "hand, in its own time",
      validate: async () => ({ issues: [{ message: "no", path: ["alpha"] }] }),
    },
  };
  const sources = [fromRecord("environment", { alpha: "right" })];

  expect((await loadConfig({ schema: sync, sources })).values).toEqual(value);
  expect((await loadConfig({ schema: slow, sources })).values).toEqual(value);
  expect((await refusedBy(loadConfig({ schema: slowAndWrong, sources }))).fields).toEqual([
    "alpha",
  ]);
});

test("a name in secrets becomes a Secret before the schema runs", async () => {
  let seen: unknown;
  const watching: StandardSchemaV1<unknown, { token: unknown }> = {
    "~standard": {
      version: 1,
      vendor: "hand",
      validate: (value: unknown) => {
        seen = value;
        return { value: value as { token: unknown } };
      },
    },
  };

  const loaded = await loadConfig({
    schema: watching,
    sources: [fromRecord("environment", { token: "S1", plain: "kept" })],
    secrets: ["token"],
  });

  expect(isSecret((seen as { token: unknown }).token)).toBe(true);
  expect(isSecret(loaded.values.token)).toBe(true);
  expect((loaded.values.token as { reveal(): string }).reveal()).toBe("S1");
  expect(JSON.stringify(loaded.values)).not.toContain("S1");
  expect(JSON.stringify(seen)).not.toContain("S1");
  expect(JSON.stringify(loaded.explain())).not.toContain("S1");
});

test("a name in secrets that is not a text refuses, and keeps the value to itself", async () => {
  const error = await refusedBy(
    loadConfig({
      schema: z.object({ token: z.unknown() }),
      sources: [fromRecord("environment", { token: { password: "S1" }, other: 1 })],
      secrets: ["token", "other"],
    }),
  );
  expect(error.code).toBe("config_invalid");
  expect(error.fields).toEqual(["other", "token"]);
  expect(everywhere(error)).not.toContain("S1");
});

test("a name in secrets that no source has is left alone", async () => {
  const loaded = await loadConfig({
    schema: z.object({ there: z.string() }),
    sources: [fromRecord("environment", { there: "yes" })],
    secrets: ["absent"],
  });
  expect(loaded.values).toEqual({ there: "yes" });
});

test("a secret that was already one is not wrapped twice", async () => {
  const kept = secret("S1");
  const loaded = await loadConfig({
    schema: z.object({ token: z.custom<unknown>(() => true) }),
    sources: [{ name: "vault", read: () => new Map([["token", { value: kept }]]) }],
    secrets: ["token"],
  });
  expect(loaded.values.token).toBe(kept);
});

test("the values are frozen when they are a plain object", async () => {
  const loaded = await loadConfig({
    schema: z.object({ alpha: z.string() }),
    sources: [fromRecord("environment", { alpha: "right" })],
  });
  expect(Object.isFrozen(loaded.values)).toBe(true);
  expect(() => {
    (loaded.values as { alpha: string }).alpha = "changed";
  }).toThrow(TypeError);
});

test("what is not a plain object is given back as it is", async () => {
  class Settings {
    constructor(readonly alpha: string) {}
  }
  const schema: StandardSchemaV1<unknown, Settings> = {
    "~standard": { version: 1, vendor: "hand", validate: () => ({ value: new Settings("right") }) },
  };
  const loaded = await loadConfig({
    schema,
    sources: [fromRecord("environment", { alpha: "right" })],
  });
  expect(loaded.values).toBeInstanceOf(Settings);
  expect(Object.isFrozen(loaded.values)).toBe(false);
});

test("fromRecord keeps every value as it is, and drops only what is undefined", () => {
  const nested = { deep: true };
  const source = fromRecord("environment", {
    nothing: null,
    no: false,
    zero: 0,
    empty: "",
    list: [],
    nested,
    gone: undefined,
  });
  const read = source.read();
  expect(source.name).toBe("environment");
  expect([...read.keys()].sort()).toEqual(["empty", "list", "nested", "no", "nothing", "zero"]);
  expect(read.get("nested")?.value).toBe(nested);
  expect(read.has("gone")).toBe(false);
  expect("place" in (read.get("nothing") ?? {})).toBe(false);
});

test("fromRecord takes the record as it was, and a later change does not reach it", () => {
  const values: Record<string, unknown> = { alpha: "first" };
  const source = fromRecord("environment", values);
  values["alpha"] = "changed";
  values["beta"] = "new";
  expect(source.read().get("alpha")?.value).toBe("first");
  expect(source.read().has("beta")).toBe(false);
});

test("what read gives back cannot change the source", () => {
  const source = fromRecord("environment", { alpha: "first" });
  (source.read() as Map<string, { value: unknown }>).set("alpha", { value: "changed" });
  expect(source.read().get("alpha")?.value).toBe("first");
});

test("no source at all still refuses by the schema", async () => {
  const error = await refusedBy(
    loadConfig({ schema: z.object({ alpha: z.string() }), sources: [] }),
  );
  expect(error.fields).toEqual(["alpha"]);
});

test("the package answers the same by its name", async () => {
  const loaded = await builtLoadConfig({
    schema: z.object({ alpha: z.string() }),
    sources: [fromRecord("environment", { alpha: "right" })],
  });
  expect(loaded.values).toEqual({ alpha: "right" });
});

test("values that are not an object at all are given back as they are", async () => {
  for (const value of [null, "a text", 7, false]) {
    const schema: StandardSchemaV1<unknown, unknown> = {
      "~standard": { version: 1, vendor: "hand", validate: () => ({ value }) },
    };
    const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
    expect(loaded.values).toBe(value);
  }
});

test("an object with no prototype is frozen too", async () => {
  const bare: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  bare["alpha"] = "right";
  const schema: StandardSchemaV1<unknown, Record<string, unknown>> = {
    "~standard": { version: 1, vendor: "hand", validate: () => ({ value: bare }) },
  };
  const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
  expect(Object.isFrozen(loaded.values)).toBe(true);
});

test("the settings are frozen as deep as they are plain objects and arrays", async () => {
  const schema = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => ({
        value: { flat: "a", nested: { deep: "b", list: [{ of: "things" }] } },
      }),
    },
  } as unknown as StandardSchemaV1;

  const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
  const values = loaded.values as {
    flat: string;
    nested: { deep: string; list: { of: string }[] };
  };

  expect(() => {
    values.flat = "z";
  }).toThrow(TypeError);
  expect(() => {
    values.nested.deep = "z";
  }).toThrow(TypeError);
  expect(() => {
    values.nested.list.push({ of: "more" });
  }).toThrow(TypeError);
  expect(() => {
    values.nested.list[0]!.of = "z";
  }).toThrow(TypeError);
});

test("a secret among the settings is left as it is, and still answers", async () => {
  const kept = secret("SECRET-1");
  const schema = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => ({ value: { key: kept, when: new Date("2026-12-22T00:00:00.000Z") } }),
    },
  } as unknown as StandardSchemaV1;

  const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
  const values = loaded.values as { key: typeof kept; when: Date };

  expect(values.key.reveal()).toBe("SECRET-1");
  expect(values.when.toISOString()).toBe("2026-12-22T00:00:00.000Z");
});

test("a list that holds itself is frozen and does not go round for ever either", async () => {
  const list: unknown[] = ["a"];
  list.push(list);
  const schema = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: { list } }) },
  } as unknown as StandardSchemaV1;

  const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
  const values = loaded.values as { list: unknown[] };

  expect(Object.isFrozen(values.list)).toBe(true);
  expect(values.list[1]).toBe(values.list);
  expect(() => values.list.push("more")).toThrow(TypeError);
});

test("settings that point at themselves are frozen and do not go round for ever", async () => {
  const round: Record<string, unknown> = { name: "itself" };
  round["self"] = round;
  const schema = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: round }) },
  } as unknown as StandardSchemaV1;

  const loaded = await loadConfig({ schema, sources: [fromRecord("environment", {})] });
  const values = loaded.values as Record<string, unknown>;

  expect(Object.isFrozen(values)).toBe(true);
  expect(values["self"]).toBe(values);
});
