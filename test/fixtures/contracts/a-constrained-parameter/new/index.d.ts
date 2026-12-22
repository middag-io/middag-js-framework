export interface Shape {
  kind: string;
}
export interface Boxed<S extends Shape> {
  value: S;
  also: S;
}
