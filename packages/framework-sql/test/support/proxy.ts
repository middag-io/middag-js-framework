/**
 * A Postgres that a test can watch and break.
 *
 * It is a small TCP proxy in front of a real Postgres. Everything the client writes is
 * read on the way through, so a test can say what the client sent without asking the
 * client. And the connection can be made to fall in each of the ways a real one falls,
 * which is the part a database alone cannot be asked for.
 *
 * It answers over HTTP as well, on a port of its own, because a test in the Workers
 * runtime cannot open a socket of the host: it reaches this by `fetch`.
 */
import { createServer as createHttp } from "node:http";
import type { Server as HttpServer } from "node:http";
import { connect, createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { findingsIn } from "./session.js";
import type { Finding } from "./session.js";
import { throughProxy } from "./where.js";
import { Wire } from "./wire.js";
import type { Sent } from "./wire.js";

/** How the next connection falls, and when. */
export interface Fault {
  /** The connection falls when the client sends a statement that matches this. */
  readonly onStatement: string;
  /**
   * `frame`: an `ErrorResponse` of the protocol, which is what Hyperdrive sends, and
   * then the socket closes. `cut`: the socket is destroyed with nothing said, which is
   * what a tunnel that falls does.
   */
  readonly how: "frame" | "cut";
  /** The code of the frame. `08006` unless the test asks for another. */
  readonly code?: string;
  /** The statement reaches the database first. For a `COMMIT` that is applied. */
  readonly passItOn?: boolean;
  /** Waits this long before it falls, so that a limit of the client can pass. */
  readonly afterMs?: number;
}

export interface Watching {
  /** What a client is given, and what the Hyperdrive binding of a test points at. */
  readonly url: string;
  /** Where a test in the Workers runtime reaches this, by `fetch`. */
  readonly control: string;
  /** Every statement that reached the socket, in order. */
  statements(): readonly Sent[];
  /** The statements of those that may not be sent on a shared connection. */
  findings(): readonly Finding[];
  /** How many connections were opened and how many of them are closed. */
  counted(): { readonly opened: number; readonly closed: number };
  /** How the next connection falls. `undefined` takes the fault away. */
  breakOn(fault: Fault | undefined): void;
  /** Forgets the statements and the count, and takes any fault away. */
  forget(): void;
  close(): Promise<void>;
}

/** An `ErrorResponse` of the protocol, with the code it is asked for. */
export function errorResponse(code: string, message: string): Buffer {
  const parts: Buffer[] = [];
  for (const [name, value] of [
    ["S", "FATAL"],
    ["V", "FATAL"],
    ["C", code],
    ["M", message],
  ]) {
    parts.push(Buffer.from(name as string, "ascii"), Buffer.from(`${value}\0`, "utf8"));
  }
  parts.push(Buffer.from([0]));
  const body = Buffer.concat(parts);
  const frame = Buffer.alloc(5 + body.length);
  frame.write("E", 0, "ascii");
  frame.writeInt32BE(body.length + 4, 1);
  body.copy(frame, 5);
  return frame;
}

interface Where {
  readonly host: string;
  readonly port: number;
}

function whereOf(url: string): Where {
  const said = new URL(url);
  return { host: said.hostname, port: Number(said.port === "" ? "5432" : said.port) };
}

/**
 * Starts the proxy in front of `to`, and the control beside it.
 *
 * The ports are given and not asked for: the Hyperdrive binding of the Workers project
 * is written in `vitest.config.ts`, which is read before any of this runs, so the
 * address cannot be learned later.
 */
export async function watchPostgres(options: {
  readonly to: string;
  readonly port: number;
  readonly controlPort: number;
}): Promise<Watching> {
  const to = whereOf(options.to);
  let sent: Sent[] = [];
  let opened = 0;
  let closed = 0;
  let fault: Fault | undefined;

  const server = createServer((fromClient: Socket) => {
    opened += 1;
    const toDatabase = connect(to.port, to.host);
    const wire = new Wire();
    let fell = false;

    const fall = (how: Fault): void => {
      if (fell) return;
      fell = true;
      if (how.how === "frame") {
        fromClient.write(
          errorResponse(how.code ?? "08006", "server closed the connection unexpectedly"),
        );
        fromClient.end();
      } else {
        fromClient.destroy();
      }
      // `end` and not `destroy`: a statement that was let through is still on its way
      // to the database, and destroying the socket would throw it away.
      toDatabase.end();
    };

    fromClient.on("data", (bytes: Buffer) => {
      const found = wire.read(bytes);
      sent.push(...found);
      const now = fault;
      const matches =
        now !== undefined &&
        found.some((one) => new RegExp(now.onStatement, "i").test(one.statement));
      if (!matches || now === undefined) {
        if (!fell) toDatabase.write(bytes);
        return;
      }
      if (now.passItOn === true && !fell) toDatabase.write(bytes);
      if (now.afterMs === undefined) fall(now);
      else setTimeout(() => fall(now), now.afterMs).unref();
    });
    toDatabase.on("data", (bytes: Buffer) => {
      if (!fell) fromClient.write(bytes);
    });
    for (const [one, other] of [
      [fromClient, toDatabase],
      [toDatabase, fromClient],
    ] as const) {
      one.on("error", () => other.destroy());
      one.on("close", () => other.destroy());
    }
    fromClient.on("close", () => {
      closed += 1;
    });
  });

  const watching: Watching = {
    url: throughProxy(options.to, options.port),
    control: `http://127.0.0.1:${options.controlPort}`,
    statements: () => sent,
    findings: () => findingsIn(sent),
    counted: () => ({ opened, closed }),
    breakOn: (next) => {
      fault = next;
    },
    forget: () => {
      sent = [];
      opened = 0;
      closed = 0;
      fault = undefined;
    },
    close: async () => {
      await Promise.all([ended(server), ended(control)]);
    },
  };

  const control = createHttp((request, answer) => {
    const asked = request.url ?? "/";
    const body: Buffer[] = [];
    request.on("data", (piece: Buffer) => body.push(piece));
    request.on("end", () => {
      const say = (what: unknown): void => {
        answer.writeHead(200, { "content-type": "application/json" });
        answer.end(JSON.stringify(what));
      };
      if (asked === "/seen") {
        say({
          statements: watching.statements(),
          findings: watching.findings(),
          counted: watching.counted(),
        });
        return;
      }
      if (asked === "/break") {
        const text = Buffer.concat(body).toString("utf8");
        watching.breakOn(text === "" ? undefined : (JSON.parse(text) as Fault));
        say({ said: "the next connection falls" });
        return;
      }
      if (asked === "/forget") {
        watching.forget();
        say({ said: "forgotten" });
        return;
      }
      answer.writeHead(404);
      answer.end();
    });
  });

  await Promise.all([listening(server, options.port), listening(control, options.controlPort)]);
  return watching;
}

function listening(server: Server | HttpServer, port: number): Promise<void> {
  return new Promise((ok, no) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      no(
        error.code === "EADDRINUSE"
          ? new Error(
              `Something else is listening on 127.0.0.1:${port}, so the tests of Postgres ` +
                "have nowhere to watch from. Free the port, or change it in `where.ts`.",
            )
          : error,
      );
    });
    // Unreferenced: these two must not be what keeps the process alive. A run that is
    // cut short — a test that times out, somebody pressing Ctrl-C — would otherwise
    // leave a process holding these ports, and the next run would find them taken and
    // refuse to start, which is a failure that looks like a fault of the code.
    server.unref();
    server.listen(port, "127.0.0.1", () => ok());
  });
}

function ended(server: Server | HttpServer): Promise<void> {
  return new Promise((ok) => server.close(() => ok()));
}
