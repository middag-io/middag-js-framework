export interface Shape {
  kind: string;
}
/** A parameter with a constraint and no default: the one shape still out of reach. */
export interface Boxed<S extends Shape> {
  value: S;
}
