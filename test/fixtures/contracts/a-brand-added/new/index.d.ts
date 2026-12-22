declare const routed: unique symbol;
export interface Route {
  readonly [routed]: true;
  readonly path: string;
}
