# @middag-io/framework-hono

The HTTP adapter of the MIDDAG Framework for TypeScript, over Hono: closed routes, one
envelope, a request id and health.

## It does not

- Hold a rule of an application: those live in the modules.
- Reach a database, a queue or a file: those are other packages.

## An application behind HTTP

```ts
const settings = z.object({ APP_NAME: z.string().min(1), API_KEY: z.custom<Secret>(isSecret) });

const createNote = route({
  method: "POST",
  path: "/v1/notes",
  access: "authenticated",
  body: z.strictObject({ text: z.string().min(1).max(500) }),
  run: async ({ body }, context) => {
    if (!context.actor) {
      throw new AppError({ kind: "internal", code: "no_actor", message: "No actor" });
    }
    return reply(201, { text: body.text, by: context.actor.id });
  },
});

export default createHttpApp({
  log: createLogger(),
  config: (bindings: Record<string, unknown>) =>
    loadConfig({
      schema: settings,
      sources: [fromRecord("environment", bindings)],
      secrets: ["API_KEY"],
    }),
  build: async () => ({
    application: createApplication({ modules: [{ name: "notes", routes: [createNote] }] }),
  }),
});
```

A test compiles and runs this example, so it cannot rot here.

## Every answer

```json
{ "success": true, "data": { "status": "ok" }, "error": null }
{ "success": false, "data": null, "error": { "code": "not_found", "message": "Not found", "requestId": "…" } }
```

Every answer carries `X-Request-Id`, and every JSON answer carries `Cache-Control: no-store`.
The id is new for each request — one that the caller sends is ignored — and it is the same
in the header, in the body of an error and in every line of the log.

## Each request, in this order

The id, the correlation, the configuration, `GET /health`, `build()`, the route, the access,
the input, and then `run()`. **The access comes before the input**, so nobody learns what is
wrong with a body they were never allowed to send: with no credential and a wrong body, the
answer is `401`.

- **`GET /health` is always public**, answers `{ "status": "ok" }` while the configuration is
  valid, and calls neither `build()` nor `application.health()`, so a public address never
  makes a database work. To publish the real checks, write a closed route that calls
  `application.health()` itself.
- **The configuration is read once for each `bindings` object.** While it fails, every path
  answers `503` with `config_invalid`, `/health` included. A failure is not kept, so the next
  request tries again.
- **`build()` runs once for each `bindings` object**, even when ten requests arrive together.
  One that throws answers `503` with `start_failed`. `start(bindings)` gives the same object,
  for a queue, a schedule or a command.
- **The correlation.** With `correlationHeader`, the value of that header when it matches
  `^[A-Za-z0-9_-]{1,64}$`; otherwise the request id. **A public caller chooses this value**,
  so it is good for tracing and never for proof.
- **An unknown address, or a known one with another method, is a `404`.** `HEAD` answers as
  the `GET` of the same path, with no body.
- **The input.** `params`, `query` and `body` pass through their schemas; a wrong one is a
  `400` with `validation_error` and the paths in `error.fields`, never a value and never what
  the schema library said. A repeated key in the query is a list. A body without
  `application/json` is `content_type_invalid`, broken JSON is `json_invalid`, and one above
  `maxBodyBytes` (1 MiB by default) is `413` with `body_too_large`, counted while it is read
  and never from a header.
- **`rawBody`** holds the exact bytes with `body` or with `raw: true`. With neither, it is
  `null` and the body was not read, so `c.req.raw.body` is still a stream — **a route like
  that limits the size itself**.
- **The signal of the context** stops in a `GET` when the caller leaves. In the other methods
  it does not, so that a write is not cut in the middle. In those methods the promise of the
  request also goes to `execution.waitUntil()`, which on Workers gives
  [up to 30 seconds](https://developers.cloudflare.com/workers/platform/limits/); what takes
  longer than that is not the work of a request.

## Errors

An `AppError` answers with its own `code`, `message` and `fields`, and the status of its
kind: `invalid` `400`, `unauthenticated` `401`, `forbidden` `403`, `not_found` `404`,
`conflict` `409`, `rate_limited` `429`, `unsupported` `501`, `partly_done` and `internal`
`500`, `dependency_failed` `502`, `not_configured` and `unavailable` `503`, `outcome_unknown`
`504`. `retryAfterSeconds` becomes `Retry-After`. **Anything else is a `500` with
`internal_error` and "Internal error"**, and nothing of the original. An error is logged once,
as `request_failed`: `error` from 500 up, `warn` below, and nothing for a `404`; from 500 up
`report` is called too, and a `report` that throws changes no answer and is logged as
`report_failed`.

`refused(context, route)`, when it is given, is called when the access of a route answered
`false` to somebody already identified and the answer is `403` — never for a `401`. The
`path` is the declared one, `/v1/invoices/:id`, with no values in it. A failure inside it is
logged as `refused_failed` and changes no answer.

`@middag-io/framework` and `hono` are peer dependencies, and the tests run against `hono@4`
and `hono@5`. Apache-2.0.
