/** Reads one setting. */
export interface Store {
  read(key: string): string;
}
