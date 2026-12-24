/**
 * The names of a run and the addresses of its users: everything of this that can be
 * answered without a database. What needs one is answered by `npm run proof:local`, which
 * builds a database the way the `README.md` of the package says to build one and is run
 * by the job `proof` of the CI on every pull request.
 */
import { expect, test } from "vitest";
import {
  aPassword,
  addressOf,
  everythingNamed,
  namesOf,
  whereAndWho,
  // @ts-expect-error -- the program is JavaScript and has no types of its own.
} from "../program/setting-up.mjs";
// @ts-expect-error -- the same.
import { SHORTEST, hidden } from "../program/secrets.mjs";
// @ts-expect-error -- the same.
import { mine } from "../program/names.mjs";

const ADMIN = hidden("postgres://an-admin:a-password-of-the-admin@a-host:6543/postgres");

test("every name of a run carries the prefix, the database included", () => {
  const names = namesOf("proof27a") as Record<string, string>;

  expect(names).toEqual({
    database: "proof27a",
    owner: "proof27a_owner",
    app: "proof27a_app",
    framework: "proof27a_framework",
    across: "proof27a_across",
  });
  // What `up` refuses to write over, and what `down` takes away, is this same list.
  for (const name of everythingNamed("proof27a") as string[]) {
    expect(mine(name, "proof27a"), name).toBe(true);
  }
  expect(everythingNamed("proof27a")).toHaveLength(5);
});

test("the address of a user is the one of the administrator, with the user in it", () => {
  const address = addressOf(ADMIN, "proof27a_app", hidden("a-password-of-the-run"), "proof27a") as {
    reveal(): string;
  };
  const where = new URL(address.reveal());

  expect(where.hostname).toBe("a-host");
  expect(where.port).toBe("6543");
  expect(where.username).toBe("proof27a_app");
  expect(where.password).toBe("a-password-of-the-run");
  expect(where.pathname).toBe("/proof27a");
  // And the one of the administrator is not in it anywhere.
  expect(address.reveal()).not.toContain("a-password-of-the-admin");
  expect(address.reveal()).not.toContain("an-admin");
});

test("the address of a user is hidden like every other credential", () => {
  const address = addressOf(ADMIN, "proof27a_app", hidden("a-password-of-the-run"), "proof27a");

  expect(`${address}`).toBe("<hidden>");
  expect(JSON.stringify({ address })).toBe('{"address":"<hidden>"}');
});

test("the password of a run is long enough to be one, and is not the one before it", () => {
  const one = aPassword() as { reveal(): string };
  const other = aPassword() as { reveal(): string };

  expect(one.reveal().length).toBeGreaterThanOrEqual(SHORTEST as number);
  expect(one.reveal()).not.toBe(other.reveal());
  // A password of this run is a credential like the ones it was given: never written.
  expect(`${one}`).toBe("<hidden>");
});

test("the password never reaches the command line, and the rest of the address does", () => {
  // `ps` reads the arguments of a running program, and every user of the machine runs it.
  // So `psql` is told the host, the port, the user and the database as arguments, and the
  // password through its environment, which is the one part of this `ps` does not show.
  const { args, password } = whereAndWho(ADMIN) as { args: string[]; password: string };

  expect(args).toEqual([
    "--host",
    "a-host",
    "--port",
    "6543",
    "--username",
    "an-admin",
    "--dbname",
    "postgres",
  ]);
  expect(args.join(" ")).not.toContain("a-password-of-the-admin");
  expect(password).toBe("a-password-of-the-admin");
});

test("an address with no port is the port Postgres answers on", () => {
  const { args } = whereAndWho(hidden("postgres://who:what@somewhere/a-database")) as {
    args: string[];
  };

  expect(args).toContain("5432");
  expect(args.at(-1)).toBe("a-database");
});

test("a password with characters of a URL in it comes out as it went in", () => {
  // A generated password is letters and digits, but an administrator's is whatever
  // somebody typed, and `@` and `/` in one are what makes an address unreadable.
  const odd = "postgres://an%2Fadmin:a%40password%2Fwith%3Athings@a-host/postgres";
  const { args, password } = whereAndWho(hidden(odd)) as { args: string[]; password: string };

  expect(password).toBe("a@password/with:things");
  expect(args).toContain("an/admin");
});
