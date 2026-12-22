/** What an adapter implements. */
export interface Store {
  read(key: string): string | undefined;
}
