/**
 * The harness of the Postgres tests, proved before anything leans on it.
 *
 * A proxy that reads the wire and a rule that refuses what belongs to a session are
 * both guards, and a guard that is not itself tested is a claim. Nothing here needs a
 * database: the far side is a server of the test that accepts whatever arrives, and
 * the near side is a socket that writes the bytes of the protocol by hand.
 */
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { connect } from "node:net";
import { afterEach, expect, test } from "vitest";
import { findingOf, findingsIn } from "./support/session.js";
import { errorResponse, watchPostgres } from "./support/proxy.js";
import { OWN_PORTS, throughProxy } from "./support/where.js";
import type { Watching } from "./support/proxy.js";
import { Wire } from "./support/wire.js";

const { proxy: PROXY, control: CONTROL, far: FAR } = OWN_PORTS;

const toClose: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of toClose.splice(0).reverse()) await close();
});

/** The bytes of a startup packet, which carries no type byte. */
function startup(): Buffer {
  const body = Buffer.from("user\0postgres\0\0", "utf8");
  const frame = Buffer.alloc(8 + body.length);
  frame.writeInt32BE(8 + body.length, 0);
  frame.writeInt32BE(196608, 4);
  body.copy(frame, 8);
  return frame;
}

/** The bytes of a simple query. */
function query(statement: string): Buffer {
  const body = Buffer.from(`${statement}\0`, "utf8");
  const frame = Buffer.alloc(5 + body.length);
  frame.write("Q", 0, "ascii");
  frame.writeInt32BE(4 + body.length, 1);
  body.copy(frame, 5);
  return frame;
}

/** The bytes of a statement that is parsed first, with the name the client gave it. */
function parse(named: string, statement: string): Buffer {
  const body = Buffer.concat([
    Buffer.from(`${named}\0${statement}\0`, "utf8"),
    Buffer.from([0, 0]),
  ]);
  const frame = Buffer.alloc(5 + body.length);
  frame.write("P", 0, "ascii");
  frame.writeInt32BE(4 + body.length, 1);
  body.copy(frame, 5);
  return frame;
}

/** A server that accepts a connection and keeps what arrives, in place of a database. */
async function farSide(): Promise<{ server: Server; got: () => Buffer }> {
  let held = Buffer.alloc(0);
  const server = createServer((socket: Socket) => {
    socket.on("data", (bytes: Buffer) => {
      held = Buffer.concat([held, bytes]);
    });
  });
  await new Promise<void>((ok) => server.listen(FAR, "127.0.0.1", () => ok()));
  toClose.push(() => new Promise<void>((ok) => server.close(() => ok())));
  return { server, got: () => held };
}

async function watching(): Promise<Watching> {
  const watch = await watchPostgres({
    to: `postgres://postgres:test@127.0.0.1:${FAR}/postgres`,
    port: PROXY,
    controlPort: CONTROL,
  });
  toClose.push(() => watch.close());
  return watch;
}

/** Opens a connection to the proxy and gives back what the proxy answers. */
async function speaking(): Promise<{
  write: (bytes: Buffer) => void;
  heard: () => Buffer;
  ended: () => boolean;
  socket: Socket;
}> {
  const socket = connect(PROXY, "127.0.0.1");
  await new Promise<void>((ok) => socket.on("connect", () => ok()));
  let heard = Buffer.alloc(0);
  let ended = false;
  socket.on("data", (bytes: Buffer) => {
    heard = Buffer.concat([heard, bytes]);
  });
  socket.on("close", () => {
    ended = true;
  });
  toClose.push(async () => {
    socket.destroy();
  });
  return {
    write: (bytes) => void socket.write(bytes),
    heard: () => heard,
    ended: () => ended,
    socket,
  };
}

/** Waits for something to become true, or gives up. */
async function until(what: () => boolean, msAtMost = 1000): Promise<void> {
  const by = Date.now() + msAtMost;
  while (!what() && Date.now() < by) await new Promise((ok) => setTimeout(ok, 5));
}

test("the address through the proxy keeps the user, the password and the database", () => {
  const was = "postgres://postgres:test@db.example:5432/notes";
  expect(throughProxy(was, 55461)).toBe("postgres://postgres:test@127.0.0.1:55461/notes");
});

test("a simple query is read from the wire, and the startup packet is not one", async () => {
  await farSide();
  const watch = await watching();
  const client = await speaking();
  client.write(startup());
  client.write(query("select 1"));
  await until(() => watch.statements().length > 0);
  expect(watch.statements()).toEqual([{ kind: "Q", statement: "select 1", named: "" }]);
});

test("a message that arrives in two pieces is one statement, not two", () => {
  const whole = query("select 'a long enough statement to cut in half'");
  const wire = new Wire();
  expect(wire.read(startup())).toEqual([]);
  expect(wire.read(whole.subarray(0, 12))).toEqual([]);
  expect(wire.read(whole.subarray(12))).toEqual([
    { kind: "Q", statement: "select 'a long enough statement to cut in half'", named: "" },
  ]);
});

test("a request for TLS does not take the place of the startup packet", () => {
  const asked = Buffer.alloc(8);
  asked.writeInt32BE(8, 0);
  asked.writeInt32BE(80877103, 4);
  const wire = new Wire();
  expect(wire.read(asked)).toEqual([]);
  expect(wire.read(startup())).toEqual([]);
  expect(wire.read(query("select 1"))).toEqual([{ kind: "Q", statement: "select 1", named: "" }]);
});

test("a statement that is parsed carries the name the client gave it", () => {
  const wire = new Wire();
  wire.read(startup());
  expect(wire.read(parse("", "select $1"))).toEqual([
    { kind: "P", statement: "select $1", named: "" },
  ]);
  expect(wire.read(parse("s1", "select $1"))).toEqual([
    { kind: "P", statement: "select $1", named: "s1" },
  ]);
});

test("what belongs to a session is refused, and what belongs to the transaction is not", () => {
  const said = (statement: string, named = ""): string | undefined =>
    findingOf({ kind: "Q", statement, named })?.reason;

  expect(said("listen changes")).toMatch(/listens/);
  expect(said("NOTIFY changes, 'one'")).toMatch(/listens/);
  expect(said("select pg_advisory_lock(1)")).toMatch(/lock of the session/);
  expect(said("select pg_advisory_unlock_all()")).toMatch(/lock of the session/);
  expect(said("select pg_advisory_xact_lock(1)")).toBeUndefined();
  expect(said("set statement_timeout = 1000")).toMatch(/no `local`/);
  expect(said("set local statement_timeout = 1000")).toBeUndefined();
  expect(said("set transaction isolation level serializable")).toBeUndefined();
  expect(said("reset statement_timeout")).toMatch(/whoever has it next/);
  expect(said("select set_config('app.customer', $1, false)")).toMatch(/`false`/);
  expect(said("select set_config('app.customer', $1, true)")).toBeUndefined();
  expect(said("prepare one as select 1")).toMatch(/with a name/);
  expect(said("select 1")).toBeUndefined();
});

test("a statement that is parsed with a name is refused, whatever it says", () => {
  expect(findingOf({ kind: "P", statement: "select 1", named: "s1" })?.reason).toMatch(
    /with a name/,
  );
  expect(findingOf({ kind: "P", statement: "select 1", named: "" })).toBeUndefined();
});

test("a comment does not hide what belongs to a session", () => {
  expect(
    findingOf({ kind: "Q", statement: "-- harmless\nlisten changes", named: "" }),
  ).toBeDefined();
  expect(
    findingOf({ kind: "Q", statement: "/* harmless */ set work_mem = '1MB'", named: "" }),
  ).toBeDefined();
});

test("the findings keep the order of what was sent", () => {
  const findings = findingsIn([
    { kind: "Q", statement: "select 1", named: "" },
    { kind: "Q", statement: "listen changes", named: "" },
    { kind: "Q", statement: "set work_mem = '1MB'", named: "" },
  ]);
  expect(findings.map((one) => one.statement)).toEqual(["listen changes", "set work_mem = '1MB'"]);
});

test("the connection falls with a frame that carries the code of the test", async () => {
  await farSide();
  const watch = await watching();
  watch.breakOn({ onStatement: "^commit$", how: "frame" });
  const client = await speaking();
  client.write(startup());
  client.write(query("commit"));
  await until(() => client.heard().length > 0);
  const heard = client.heard();
  expect(String.fromCharCode(heard[0] as number)).toBe("E");
  expect(heard.toString("utf8")).toContain("08006");
});

test("the connection is cut with nothing said", async () => {
  await farSide();
  const watch = await watching();
  watch.breakOn({ onStatement: "^commit$", how: "cut" });
  const client = await speaking();
  client.write(startup());
  client.write(query("commit"));
  await until(() => client.ended());
  expect(client.heard()).toHaveLength(0);
  expect(client.ended()).toBe(true);
});

test("a statement that is let through reaches the database before the connection falls", async () => {
  const far = await farSide();
  const watch = await watching();
  watch.breakOn({ onStatement: "^commit$", how: "frame", passItOn: true });
  const client = await speaking();
  client.write(startup());
  client.write(query("commit"));
  await until(() => client.heard().length > 0);
  expect(far.got().toString("utf8")).toContain("commit");
});

test("a statement that is not let through never reaches the database", async () => {
  const far = await farSide();
  const watch = await watching();
  watch.breakOn({ onStatement: "^commit$", how: "frame" });
  const client = await speaking();
  client.write(startup());
  client.write(query("commit"));
  await until(() => client.heard().length > 0);
  expect(far.got().toString("utf8")).not.toContain("commit");
});

test("the fall waits when the test asks it to, so that a limit can pass first", async () => {
  await farSide();
  const watch = await watching();
  watch.breakOn({ onStatement: "^select", how: "frame", afterMs: 150 });
  const client = await speaking();
  client.write(startup());
  const at = Date.now();
  client.write(query("select pg_sleep(10)"));
  await until(() => client.heard().length > 0, 2000);
  expect(Date.now() - at).toBeGreaterThanOrEqual(140);
});

test("the connections are counted, and forgetting clears what was seen", async () => {
  await farSide();
  const watch = await watching();
  const client = await speaking();
  client.write(startup());
  client.write(query("select 1"));
  await until(() => watch.statements().length > 0);
  expect(watch.counted().opened).toBe(1);
  expect(watch.counted().closed).toBe(0);
  client.socket.destroy();
  await until(() => watch.counted().closed === 1);
  expect(watch.counted()).toEqual({ opened: 1, closed: 1 });
  watch.forget();
  expect(watch.statements()).toEqual([]);
  expect(watch.counted()).toEqual({ opened: 0, closed: 0 });
});

test("a test in another runtime reads the same through the control", async () => {
  await farSide();
  const watch = await watching();
  const client = await speaking();
  client.write(startup());
  client.write(query("listen changes"));
  await until(() => watch.statements().length > 0);

  const seen = (await (await fetch(`${watch.control}/seen`)).json()) as {
    statements: { statement: string }[];
    findings: { reason: string }[];
    counted: { opened: number };
  };
  expect(seen.statements.map((one) => one.statement)).toEqual(["listen changes"]);
  expect(seen.findings).toHaveLength(1);
  expect(seen.counted.opened).toBe(1);

  await fetch(`${watch.control}/forget`, { method: "POST" });
  expect(watch.statements()).toEqual([]);
});

test("the control sets the fault that the next connection falls with", async () => {
  await farSide();
  const watch = await watching();
  await fetch(`${watch.control}/break`, {
    method: "POST",
    body: JSON.stringify({ onStatement: "^commit$", how: "frame", code: "57P01" }),
  });
  const client = await speaking();
  client.write(startup());
  client.write(query("commit"));
  await until(() => client.heard().length > 0);
  expect(client.heard().toString("utf8")).toContain("57P01");
});

test("the frame is a well formed ErrorResponse", () => {
  const frame = errorResponse("08006", "server closed the connection unexpectedly");
  expect(String.fromCharCode(frame[0] as number)).toBe("E");
  expect(frame.readInt32BE(1)).toBe(frame.length - 1);
  expect(frame[frame.length - 1]).toBe(0);
  expect(frame.toString("utf8")).toContain("08006");
});
