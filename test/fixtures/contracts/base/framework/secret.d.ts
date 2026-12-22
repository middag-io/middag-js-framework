/** A value that does not turn into text. Only `reveal()` gives it. */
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
/** Keeps a text as a secret. */
export declare function secret(value: string): Secret;
/**
 * Whether a value is a secret of ours. It reads the mark, not `instanceof`, because an
 * application may load two copies of the package, and it fails closed: an object that only
 * looks the part is not one.
 */
export declare function isSecret(value: unknown): value is Secret;
//# sourceMappingURL=secret.d.ts.map