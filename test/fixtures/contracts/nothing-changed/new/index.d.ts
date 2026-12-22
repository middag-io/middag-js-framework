export interface Store {
  read(key: string): string;
}
export declare function make(): Store;
