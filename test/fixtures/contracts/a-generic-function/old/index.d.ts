export interface Mod<R> {
  name: string;
  routes: R;
}
/** Generic, and compared all the same: `typeof` keeps the parameters. */
export declare function make<R = never>(options: { mods: readonly (Mod<R> | (() => Mod<R>))[] }): R;
