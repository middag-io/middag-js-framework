/**
 * The messages a Postgres client sends, read from the bytes themselves.
 *
 * A test that asks the client what it did believes the client. This reads the wire
 * instead: every statement here is one that reached the socket, in the order it was
 * written to it, whichever runtime wrote it.
 *
 * Only the frontend side is read, and only what carries a statement. The protocol is
 * the one of version 3.0, which every Postgres since 7.4 speaks.
 */

/** What the client sent: a statement, and the name it gave it, if it gave one. */
export interface Sent {
  /** `Q` for a simple query, `P` for one that is parsed before it runs. */
  readonly kind: "Q" | "P";
  readonly statement: string;
  /** The name of a prepared statement. Empty when the client did not name it. */
  readonly named: string;
}

const START = Symbol("before the first message");

/**
 * Reads the bytes a client writes, in the pieces TCP gives them, and answers the
 * statements it finds. Keeps what is left of a message that arrived in parts.
 */
export class Wire {
  #held: Buffer = Buffer.alloc(0);
  #at: typeof START | "typed" = START;

  /** The statements in these bytes, in order. Bytes of half a message are kept. */
  read(bytes: Buffer): readonly Sent[] {
    this.#held = this.#held.length === 0 ? bytes : Buffer.concat([this.#held, bytes]);
    const found: Sent[] = [];
    for (;;) {
      const one = this.#next();
      if (one === "nothing more") break;
      if (one !== "not a statement") found.push(one);
    }
    return found;
  }

  /** The first message of the buffer, taken out of it. */
  #next(): Sent | "not a statement" | "nothing more" {
    // The first message a client sends carries no type: it is the startup packet, or
    // the one that asks for TLS. Both are only a length and what follows it.
    if (this.#at === START) {
      if (this.#held.length < 4) return "nothing more";
      const length = this.#held.readInt32BE(0);
      if (this.#held.length < length) return "nothing more";
      this.#held = this.#held.subarray(length);
      // A request for TLS is answered with one byte and then the startup packet comes,
      // so the next message has no type either.
      const asked = length === 8;
      if (!asked) this.#at = "typed";
      return "not a statement";
    }

    if (this.#held.length < 5) return "nothing more";
    const length = this.#held.readInt32BE(1);
    if (this.#held.length < length + 1) return "nothing more";
    const kind = String.fromCharCode(this.#held[0] as number);
    const body = this.#held.subarray(5, length + 1);
    this.#held = this.#held.subarray(length + 1);

    if (kind === "Q") {
      return { kind: "Q", statement: stringAt(body, 0).text, named: "" };
    }
    if (kind === "P") {
      const named = stringAt(body, 0);
      const statement = stringAt(body, named.after);
      return { kind: "P", statement: statement.text, named: named.text };
    }
    return "not a statement";
  }
}

/** The string that starts at `from` and ends at the first zero, and where it ended. */
function stringAt(body: Buffer, from: number): { text: string; after: number } {
  const zero = body.indexOf(0, from);
  const end = zero === -1 ? body.length : zero;
  return { text: body.toString("utf8", from, end), after: end + 1 };
}
