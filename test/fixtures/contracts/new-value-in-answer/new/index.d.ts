export interface Store {
  state(): "ready" | "busy" | "gone";
}
