export interface Mod<R> {
  name: string;
}
export declare function make<R = never>(options: { mods: readonly Mod<R>[] }): R;
export declare function plain(options: { mods: readonly string[] }): void;
