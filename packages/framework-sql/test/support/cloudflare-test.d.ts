/**
 * What `cloudflare:test` gives a test, in the little of it that these tests use.
 *
 * The plugin ships its own declarations, under `@cloudflare/vitest-plugin/types`, but
 * they are written against `Cloudflare.Env`, which comes from the types of the Workers
 * runtime, and this repository does not install them: nothing here is written against
 * a generated environment. What a test reads is the bindings of `vitest.config.ts`,
 * and they are read by name, so this says that and no more.
 */
declare module "cloudflare:test" {
  export const env: Record<string, unknown>;
  /** The Worker of `main`, reached by a real request of the runtime. */
  export const SELF: {
    fetch(input: string | Request, init?: RequestInit): Promise<Response>;
  };
}
