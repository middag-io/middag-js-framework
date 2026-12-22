export interface Store {
  read(key: string, fallback?: string): string;
}
