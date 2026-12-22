export interface Store {
  read(key: string): string;
}
export interface Gone {
  name: string;
}
