/** Reads one setting, and says so in another way. */
export interface Store {
  // The same signature, said again.
  read(key: string): string;
}
