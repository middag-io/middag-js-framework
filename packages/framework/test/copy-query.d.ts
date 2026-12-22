// The test of the mark loads a second copy of the module with another address, as
// middag-io/middag-js-framework#3 asks. Vite answers a module of its own for a query it does
// not know; TypeScript has no rule for such an address, so it is declared here.
declare module "*?copy" {
  export * from "@middag-io/framework";
}
