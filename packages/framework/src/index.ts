export const VERSION: string = "0.0.0";

export { AppError, isAppError } from "./errors.js";
export type { Effect, ErrorKind, OperationResult, Outcome } from "./errors.js";
export { done, failed, refused, unknown, withCleanup } from "./results.js";
