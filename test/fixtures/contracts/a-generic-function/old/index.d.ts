export interface Mod<R> {
  name: string;
}
/** Generic, so two of these are compared by unifying `R`, and a difference can vanish. */
export declare function make<R = never>(options: { mods: readonly (Mod<R> | (() => Mod<R>))[] }): R;
/** The same narrowing on a plain function, which is found. */
export declare function plain(options: { mods: readonly (string | number)[] }): void;
