/** A value that does not turn into text. Only `reveal()` gives it. */

/** What every way of writing a secret gives instead of the value. */
const REDACTED = "[redacted]" as const;

/**
 * The mark of a `Secret`, in the registry of symbols of the runtime, so that one made by one
 * copy of the package is known by another.
 */
const MARK: unique symbol = Symbol.for("@middag-io/framework/Secret");

/** How Node.js asks an object to show itself. The Workers runtime ignores it. */
const INSPECT: unique symbol = Symbol.for("nodejs.util.inspect.custom");

/** A secret: the value is reached by `reveal()` and by nothing else. */
export interface Secret {
  /** The only way to the value. */
  reveal(): string;
  toString(): "[redacted]";
  toJSON(): "[redacted]";
}

/** Where a value lives, such as `op://vault/item/field`. Reading it comes in a later release. */
export interface SecretRef {
  readonly ref: string;
}

/**
 * The value lives in a private field, which is not a property: `Object.keys`, the spread,
 * `Object.getOwnPropertyNames`, `structuredClone` and the inspection of Node.js with
 * `showHidden` all see nothing, even with the custom inspection turned off.
 */
class Kept implements Secret {
  readonly #value: string;

  constructor(value: string) {
    if (typeof value !== "string") {
      throw new TypeError("A secret is made of a text.");
    }
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): "[redacted]" {
    return REDACTED;
  }

  toJSON(): "[redacted]" {
    return REDACTED;
  }

  /** `${secret}`, `"" + secret` and `Number(secret)` all end here. */
  [Symbol.toPrimitive](): "[redacted]" {
    return REDACTED;
  }

  [INSPECT](): "[redacted]" {
    return REDACTED;
  }
}

Object.defineProperty(Kept.prototype, MARK, { value: true });

/** Keeps a text as a secret. */
export function secret(value: string): Secret {
  return new Kept(value);
}

/**
 * Whether a value is a secret of ours. It reads the mark, not `instanceof`, because an
 * application may load two copies of the package, and it fails closed: an object that only
 * looks the part is not one.
 */
export function isSecret(value: unknown): value is Secret {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<PropertyKey, unknown>;
  return candidate[MARK] === true && typeof candidate["reveal"] === "function";
}
