export const VERSION: string = "0.0.0";

export { AppError, isAppError } from "./errors.js";
export type { Effect, ErrorKind, OperationResult, Outcome } from "./errors.js";
export { done, failed, refused, unknown, withCleanup } from "./results.js";
export { isSecret, secret } from "./secret.js";
export type { Secret, SecretRef } from "./secret.js";
export { fromRecord, loadConfig } from "./config.js";
export type { ConfigSource, LoadedConfig } from "./config.js";
export { createLogger } from "./log.js";
export type { Logger, LogLevel } from "./log.js";
export type { Clock, Ids } from "./runtime.js";
