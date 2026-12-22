export interface Store {
  tell(level: "info" | "warn"): void;
}
