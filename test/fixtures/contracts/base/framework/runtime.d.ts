/** What a module asks for instead of reaching the runtime itself. */
/** The time, as a parameter, so that a test can hold it still. */
export interface Clock {
    now(): Date;
}
/** New identifiers, as a parameter, for the same reason. */
export interface Ids {
    next(): string;
}
//# sourceMappingURL=runtime.d.ts.map