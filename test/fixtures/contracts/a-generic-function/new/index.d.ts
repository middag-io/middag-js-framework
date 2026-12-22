export interface Mod<R> {
  name: string;
  routes: R;
}
export declare function make<R = never>(options: { mods: readonly Mod<R>[] }): R;
