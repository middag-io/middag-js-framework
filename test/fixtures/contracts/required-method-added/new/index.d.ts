export interface Store {
  read(key: string): string | undefined;
  clear(): void;
}
