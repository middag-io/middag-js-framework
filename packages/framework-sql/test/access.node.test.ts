/**
 * Who may act for which customer, against a real Postgres with the real table.
 *
 * The migration is applied here rather than a table written by hand: what is being proved
 * is the behaviour a project gets, and that includes what the table itself refuses.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Every file of this suite makes a database of its own, against one server, at the same
 * time. Making one is quick alone and is not under that load: the default of five seconds
 * is a limit on the machine and not on the code, and a hook that times out there reads
 * like a defect that is not one.
 */
const SLOW = 60_000;
vi.setConfig({ testTimeout: SLOW, hookTimeout: SLOW });
import { Pool } from "pg";
import { createContext, isAppError } from "@middag-io/framework";
import type { Actor, Context } from "@middag-io/framework";
import { memoryLogger } from "@middag-io/framework/testing";
import type { AppError } from "@middag-io/framework";
import { customerAccessAdminOn, customerAccessOn } from "../src/access.js";
import type { Ask } from "../src/access.js";
import { freshDatabase } from "./support/postgres.js";
import { verdictOn, whyItFailed } from "./support/needs.js";
import { DATABASE } from "./support/where.js";

const verdict = verdictOn(DATABASE !== undefined, process.env["CI"] === "true");

test("in CI there is a database to run against", () => {
  expect(verdict === "fail" ? whyItFailed("TEST_POSTGRES_URL") : "there is one").toBe(
    "there is one",
  );
});

const ANA: Actor = { type: "person", id: "ana" };
const SCHOOL_A = "school-a";
const SCHOOL_B = "school-b";

async function refusedBy(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    expect(isAppError(error), `not an AppError: ${String(error)}`).toBe(true);
    return error as AppError;
  }
  throw new Error("it answered where it had to refuse");
}

describe.skipIf(verdict !== "run")("who may act for which customer", () => {
  // A database of its own. Every file of this suite runs against the same server, and a
  // test that dropped a table of the shared one would take the migrations of another file
  // with it — which is what happened the first time this was written.
  let own: Awaited<ReturnType<typeof freshDatabase>>;
  let pool: Pool;
  const ask: Ask = async (sql, parameters) =>
    (await pool.query(sql, [...parameters])).rows as readonly Record<string, unknown>[];

  const access = customerAccessOn(ask);
  const admin = customerAccessAdminOn(ask);

  function aContext(actor: Actor | null): { context: Context; lines: () => readonly unknown[] } {
    const log = memoryLogger();
    return {
      context: createContext({ requestId: "req_1", origin: "api", log, actor }),
      lines: () => log.lines,
    };
  }

  beforeAll(async () => {
    own = await freshDatabase();
    pool = new Pool({ connectionString: own.url });
    pool.on("error", () => undefined);
  });

  afterAll(async () => {
    await pool.end();
    await own.drop();
  });

  beforeEach(async () => {
    await pool.query("drop table if exists framework_customer_access");
    await pool.query(
      readFileSync(
        "packages/framework-sql/migrations/postgres/0002_framework_customer_access.sql",
        "utf8",
      ),
    );
  });

  test("no row at all is no", async () => {
    expect(await access.may(ANA, SCHOOL_A)).toBe(false);
  });

  test("a row that is there is yes, and only for that customer", async () => {
    await admin.grant(ANA, SCHOOL_A, aContext(ANA).context);
    expect(await access.may(ANA, SCHOOL_A)).toBe(true);
    expect(await access.may(ANA, SCHOOL_B)).toBe(false);
  });

  test("a row that has ended is no", async () => {
    const context = aContext(ANA).context;
    await admin.grant(ANA, SCHOOL_A, context, new Date(Date.now() + 60_000));
    expect(await access.may(ANA, SCHOOL_A)).toBe(true);
    // The clock moves, and nothing else does.
    const later = customerAccessOn(ask, () => new Date(Date.now() + 120_000));
    expect(await later.may(ANA, SCHOOL_A)).toBe(false);
    expect(await later.list(ANA)).toEqual([]);
  });

  test("a row of another kind of actor with the same id is no", async () => {
    // A job called `ana` is not the person called `ana`. Reading the id alone would hand
    // one the customers of the other.
    await admin.grant({ type: "job", id: "ana" }, SCHOOL_A, aContext(ANA).context);
    expect(await access.may({ type: "job", id: "ana" }, SCHOOL_A)).toBe(true);
    expect(await access.may(ANA, SCHOOL_A)).toBe(false);
  });

  test("an actor with no id is no, and asks the database nothing", async () => {
    let asked = 0;
    const counting = customerAccessOn(async (sql, parameters) => {
      asked += 1;
      return ask(sql, parameters);
    });
    expect(await counting.may({ type: "person", id: "" }, SCHOOL_A)).toBe(false);
    expect(await counting.list({ type: "person", id: "" })).toEqual([]);
    expect(asked).toBe(0);
  });

  test("a database that is down is an error, and never false", async () => {
    // The case that matters most here. A database that is down is not a person without
    // access, and answering `false` would lock everybody out quietly and call it a
    // refusal — which is a refusal nobody would ever investigate.
    const broken = customerAccessOn(async () => {
      throw new Error("the connection went away");
    });
    await expect(broken.may(ANA, SCHOOL_A)).rejects.toThrow("the connection went away");
    await expect(broken.list(ANA)).rejects.toThrow("the connection went away");
  });

  test("revoking is worth something in the next question, with nothing held", async () => {
    const context = aContext(ANA).context;
    await admin.grant(ANA, SCHOOL_A, context);
    expect(await access.may(ANA, SCHOOL_A)).toBe(true);
    expect(await admin.revoke(ANA, SCHOOL_A, context)).toBe(true);
    // The same object, asked again: nothing is kept between the two.
    expect(await access.may(ANA, SCHOOL_A)).toBe(false);
    // And a second revoke says there was nothing to take.
    expect(await admin.revoke(ANA, SCHOOL_A, context)).toBe(false);
  });

  test("granting twice moves the end instead of making a second row", async () => {
    const context = aContext(ANA).context;
    await admin.grant(ANA, SCHOOL_A, context, new Date(Date.now() + 60_000));
    await admin.grant(ANA, SCHOOL_A, context);
    const rows = await pool.query(
      "select count(*)::int as n, until from framework_customer_access group by until",
    );
    expect(rows.rows[0]?.n).toBe(1);
    expect(rows.rows[0]?.until).toBeNull();
  });

  test("the list is in the order of the reference", async () => {
    const context = aContext(ANA).context;
    for (const one of ["school-c", "school-a", "school-b"]) {
      await admin.grant(ANA, one, context);
    }
    expect(await access.list(ANA)).toEqual(["school-a", "school-b", "school-c"]);
  });

  test("a customer above another is one more row, and no other rule", async () => {
    // A reseller sees the customers below it because it has a row for each one. There is
    // nothing else to go wrong, and nothing to keep in step.
    const context = aContext(ANA).context;
    const reseller: Actor = { type: "person", id: "reseller" };
    for (const one of [SCHOOL_A, SCHOOL_B]) await admin.grant(reseller, one, context);
    await admin.grant(ANA, SCHOOL_A, context);
    expect(await access.list(reseller)).toEqual([SCHOOL_A, SCHOOL_B]);
    expect(await access.list(ANA)).toEqual([SCHOOL_A]);
  });

  test("more customers than it will say is a refusal, and never a part of the list", async () => {
    // A list cut short reads exactly like a complete one: a screen would show nine hundred
    // of a thousand and nobody would know which hundred were missing.
    const many = Array.from(
      { length: 1001 },
      (_one, index) => `c-${String(index).padStart(5, "0")}`,
    );
    await pool.query(
      "insert into framework_customer_access (actor_type, actor_id, customer_ref)" +
        " select 'person', 'ana', unnest($1::text[])",
      [many],
    );
    const refused = await refusedBy(async () => access.list(ANA));
    expect(refused.code).toBe("access_list_too_long");
    expect(refused.kind).toBe("unsupported");
  });

  test("exactly as many as it will say is answered whole", async () => {
    const many = Array.from(
      { length: 1000 },
      (_one, index) => `c-${String(index).padStart(5, "0")}`,
    );
    await pool.query(
      "insert into framework_customer_access (actor_type, actor_id, customer_ref)" +
        " select 'person', 'ana', unnest($1::text[])",
      [many],
    );
    expect(await access.list(ANA)).toHaveLength(1000);
  });

  describe("writing is done by somebody", () => {
    test("a context with no actor is refused, by grant and by revoke", async () => {
      const nobody = aContext(null).context;
      expect((await refusedBy(async () => admin.grant(ANA, SCHOOL_A, nobody))).code).toBe(
        "access_person_missing",
      );
      expect((await refusedBy(async () => admin.revoke(ANA, SCHOOL_A, nobody))).code).toBe(
        "access_person_missing",
      );
    });

    test("and nothing was written on the way to the refusal", async () => {
      const nobody = aContext(null).context;
      await refusedBy(async () => admin.grant(ANA, SCHOOL_A, nobody));
      expect(await access.may(ANA, SCHOOL_A)).toBe(false);
    });

    test("who did it is in the line of the log", async () => {
      const held = aContext({ type: "person", id: "the-operator" });
      await admin.grant(ANA, SCHOOL_A, held.context);
      await admin.revoke(ANA, SCHOOL_A, held.context);
      const lines = held.lines() as Record<string, unknown>[];
      const granted = lines.find((one) => one["event"] === "customer_access_granted");
      const revoked = lines.find((one) => one["event"] === "customer_access_revoked");
      expect(granted?.["byId"]).toBe("the-operator");
      expect(granted?.["customerRef"]).toBe(SCHOOL_A);
      expect(revoked?.["byId"]).toBe("the-operator");
      expect(revoked?.["went"]).toBe(true);
    });
  });
});
