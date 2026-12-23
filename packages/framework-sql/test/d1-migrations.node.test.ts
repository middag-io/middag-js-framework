/**
 * The D1 side, against the runner of D1, which is Wrangler's. What is proved here is that
 * the files the program copies are files Wrangler applies, and that the name of the
 * environment is written once in each database and not by a migration — because Wrangler
 * applies one folder to the test database and to production both.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { addToD1, environmentSql } from "../src/program/cli.js";

/** Wrangler starts a runtime of its own for each command. */
const SLOW = 300_000;

const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));

function wrangler(where: string, args: readonly string[]): string {
  return execFileSync(
    process.execPath,
    [join(REPOSITORY, "node_modules", "wrangler", "bin", "wrangler.js"), ...args],
    {
      cwd: where,
      // Wrangler asks before it changes a database, and takes the fallback when nobody is
      // there to answer.
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      stdio: "pipe",
    },
  ).toString();
}

/** A folder with a configuration of Wrangler, a folder of migrations, and a database. */
function project(): { folder: string; migrations: string; state: (name: string) => string } {
  const folder = mkdtempSync(join(tmpdir(), "framework-sql-d1-"));
  mkdirSync(join(folder, "migrations"));
  writeFileSync(
    join(folder, "wrangler.json"),
    JSON.stringify({
      name: "d1-of-the-test",
      compatibility_date: "2026-12-01",
      d1_databases: [
        {
          binding: "DB",
          database_name: "d1-of-the-test",
          database_id: "local",
          migrations_dir: "migrations",
        },
      ],
    }),
  );
  return {
    folder,
    migrations: join(folder, "migrations"),
    state: (name: string) => join(folder, `state-${name}`),
  };
}

function nothing(): { out: (line: string) => void; err: (line: string) => void } {
  return { out: () => undefined, err: () => undefined };
}

test(
  "what add-d1 copies is what Wrangler applies, and a second add-d1 copies nothing",
  async () => {
    const it = project();
    writeFileSync(
      join(it.migrations, "0001_theirs.sql"),
      "create table theirs (id integer primary key);",
    );
    expect(addToD1(it.migrations, nothing())).toBe(1);

    const applied = wrangler(it.folder, [
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
    ]);
    expect(applied).toContain("0002_framework_environment.sql");

    const tables = wrangler(it.folder, [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
      "--json",
      "--command",
      "select name from sqlite_master where type = 'table' order by name",
    ]);
    expect(tables).toContain("framework_environment");
    expect(tables).toContain("theirs");

    // Again: nothing to copy, and Wrangler has nothing left to apply either.
    expect(addToD1(it.migrations, nothing())).toBe(0);
    const twice = wrangler(it.folder, [
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
    ]);
    expect(twice).toContain("No migrations to apply");
  },
  SLOW,
);

test(
  "two local databases, from the same folder, keep two names of environment",
  async () => {
    const it = project();
    addToD1(it.migrations, nothing());

    for (const [database, name] of [
      ["one", "staging"],
      ["other", "production"],
    ] as const) {
      wrangler(it.folder, [
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        "--persist-to",
        it.state(database),
      ]);
      // The name is written here, by the command, and never by a migration: the folder is
      // the same folder for both, so a migration that wrote it would give them one name.
      wrangler(it.folder, [
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        it.state(database),
        "--command",
        environmentSql(name),
      ]);
      // And again, which is what a pipeline that runs twice does.
      wrangler(it.folder, [
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        it.state(database),
        "--command",
        environmentSql(name === "staging" ? "staging" : "production"),
      ]);
    }

    for (const [database, name] of [
      ["one", "staging"],
      ["other", "production"],
    ] as const) {
      const rows = wrangler(it.folder, [
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        it.state(database),
        "--json",
        "--command",
        "select name from framework_environment",
      ]);
      expect(rows).toContain(name);
      expect(rows).not.toContain(name === "staging" ? "production" : "staging");
    }
  },
  SLOW,
);

test(
  "a second name does not take the place of the first, which is what keeps the two apart",
  async () => {
    const it = project();
    addToD1(it.migrations, nothing());
    wrangler(it.folder, [
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
    ]);
    wrangler(it.folder, [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
      "--command",
      environmentSql("staging"),
    ]);
    wrangler(it.folder, [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
      "--command",
      environmentSql("production"),
    ]);

    const rows = wrangler(it.folder, [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      it.state("one"),
      "--json",
      "--command",
      "select name from framework_environment",
    ]);
    expect(rows).toContain("staging");
    expect(rows).not.toContain("production");
  },
  SLOW,
);
