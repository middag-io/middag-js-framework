/**
 * A real server for one application, with `@hono/node-server`, which is a dependency of
 * the example alone. A server of ours comes in a later release.
 *
 * It lives apart from `server.ts` so that a test starts the same server on a free port
 * without `server.ts` starting one of its own on being imported.
 */
import { serve } from "@hono/node-server";

/** How long an open request has, once the service was asked to stop. */
const GOODBYE_MS = 10_000;

/** What `serve()` answers, as much of it as this file uses. */
type Server = { close(done: (error?: unknown) => void): void };

/**
 * Starts a real server for one application. It takes the application, so that a test
 * starts the same server on a free port, and `server.ts` only calls it.
 */
export function startServer(
  app: { fetch(request: Request, bindings: Record<string, unknown>): Promise<Response> },
  options: { port: number; env: Record<string, unknown> },
): { server: Server; port: number; stop(): Promise<void> } {
  const server = serve({
    // The second argument of `@hono/node-server` is a new object for each request, and
    // with it the application would be built again every time.
    fetch: (request: Request) => app.fetch(request, options.env),
    port: options.port,
  }) as Server & { address(): { port: number } | string | null };

  const where = server.address();
  const port = typeof where === "object" && where !== null ? where.port : options.port;

  return {
    server,
    port,
    stop: () =>
      new Promise<void>((done) => {
        const late = setTimeout(() => done(), GOODBYE_MS);
        server.close(() => {
          clearTimeout(late);
          done();
        });
      }),
  };
}
