# MIDDAG Framework for TypeScript

An open-source base for services, tools and screens: established packages inside, interfaces
of our own outside. The domain of an application imports `@middag-io/framework` and never
sees Cloudflare, Node.js, Postgres or Hono.

> **State: under construction.** There is no published version yet. `0.1.0` is being built,
> one issue at a time, in
> [its release issue](https://github.com/middag-io/middag-js-framework/issues/1). The rest of
> this page says what is designed, and marks what does not exist.

- [Interfaces](./docs/interfaces.md): what a project imports and writes, with examples.
- [Providers](./docs/providers.md): what works and what does not in Cloudflare, Node.js,
  Postgres and D1.

## Who it is for

Who writes a service or a tool in TypeScript that has to stay correct when something fails:
one that serves several customers from the same database, charges, or runs work in the
background. It runs in Cloudflare Workers and in Node.js, with the same domain.

It is not for a page with no server, nor for who wants a complete platform with a panel, a
Model and generators.

## The idea in five lines

1. The domain of a project imports only `@middag-io/framework`.
2. Each provider is an adapter of an interface of ours, and passes the same tests.
3. A dependency is a parameter. There is no container and nothing is discovered.
4. What does not work everywhere says so, and refuses before any effect.
5. A project uses only the packages it needs.

## How it looks

**This is the design. The code does not exist yet.** Paying an invoice: the change and the
receipt are written together or not at all, only for the customer of the request.

```ts
export async function payInvoice(
  id: string,
  context: Context,
  { customers, jobs, clock }: { customers: Customers<Tables>; jobs: Jobs; clock: Clock },
) {
  // Only the rows of this customer
  const db = customers.for(context);
  const paid_at = clock.now().toISOString();
  await db.atomic([
    // No row, or two: everything is undone, with this code
    db.expectRows(
      db.query
        .updateTable("invoice")
        .set({ paid_at })
        .where("id", "=", id)
        .where("paid_at", "is", null),
      1,
      "invoice_already_paid",
    ),
    jobs.enqueue(sendReceipt, { invoiceId: id }, context),
  ]);
}
```

The route says who enters. Without `access`, it does not compile:

```ts
const pay = route({
  method: "POST",
  path: "/v1/invoices/:id/payment",
  access: (context) => canPay(context),
  params: z.object({ id: z.uuid() }),
  run: async ({ params }, context) => {
    await payInvoice(params.id, context, store);
    return { id: params.id };
  },
});
```

## What it does, and what it does not

| Part          | It does                                                                                             | It does not                                                         |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Errors        | One type, with a stable code. An outcome that nobody knows is `outcome_unknown`, and never "failed" | Show the original error to who called                               |
| Configuration | A missing or wrong setting stops the start. A secret has a type of its own, and prints `[redacted]` | Keep the secrets                                                    |
| Routes        | Closed by default, one envelope, a request id                                                       | Hide Hono: the project can reach it                                 |
| Customers     | A filter that enters every query; on Postgres, row-level security behind it                         | Give D1 a second barrier. Create the database                       |
| Repeats       | The key in the same write as the effect, and the intention written before a call that charges       | Undo an effect in another system                                    |
| Jobs          | Written with the fact, new attempts, a limit, one worker at a time, the history                     | Promise that an effect happens once: that is the key. Have a screen |
| Personal data | Each module says what it exports and erases, and one call runs them all                             | Keep the request or its proof. It is a tool, not a legal guarantee  |
| Audit         | Nothing                                                                                             | Record who did what in the application                              |
| Screens       | The call from the browser to the API, and the reload of an old page                                 | Have components, or import React                                    |

It has no container, no decorator, no Model and no command that writes code for the project.

## Packages

| Package                                                  | Holds                                                                                                                                            | State              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| [`@middag-io/framework`](./packages/framework)           | Errors, configuration, log, modules and events, every interface, and its tests in `/testing`. Later: HTTP client, mail, signed notices and texts | Being built, 0.1.0 |
| [`@middag-io/framework-hono`](./packages/framework-hono) | The HTTP adapter: closed routes, one envelope, a request id. Later: session and sign-in                                                          | Being built, 0.1.0 |
| `@middag-io/framework-sql`                               | Postgres and D1: client, migrations, customers. Later: repeats, calls that charge, jobs                                                          | Specified, 0.2.0   |
| `@middag-io/framework-cloudflare`                        | Queue, files, cache, schedule and rate limit on Cloudflare                                                                                       | Designed           |
| `@middag-io/framework-node`                              | The same on Node.js, and the server that stops without losing work                                                                               | Designed           |
| `@middag-io/framework-cli`                               | Plan, confirmation, result and exit codes of a command                                                                                           | Designed           |
| `@middag-io/framework-client`                            | The call from the browser                                                                                                                        | Designed           |

They will share one version, so a project never has to find out which ones work together.

## Who may import what

```text
domain of the project  ->  @middag-io/framework
framework-*            ->  @middag-io/framework, and the packages of its provider
@middag-io/framework   ->  nothing of ours, no provider, no web framework
```

No adapter imports another one. `scripts/boundaries.mjs` holds this rule, and an import
outside it fails the build. The exact table is in [AGENTS.md](./AGENTS.md).

In a project:

```text
src/
  domain/      rules; imports only @middag-io/framework
  data/        queries; imports @middag-io/framework-sql
  modules/     one file per area: joins domain, data and routes
  app.ts       createApplication() with the list of modules
  worker.ts    entry for Cloudflare
  server.ts    entry for Node.js
migrations/
test/
```

[`examples/service`](./examples/service) will be this, running in both places with the same
answers. It is never published.

## Order of construction

A step is done when its proof passes, and not when the code is written.

| Step                                                                            | Delivers                                              | Proof                                                                                                         | Needs          |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------- |
| **Base**, [0.1.0](https://github.com/middag-io/middag-js-framework/issues/1)    | `framework`, `framework-hono`, the example            | The same answers in Workers and in Node.js, from the installed packages                                       | nothing        |
| **Data**, [0.2.0](https://github.com/middag-io/middag-js-framework/issues/12)   | `framework-sql`                                       | With two customers, the tests fail when the filter is taken out; on Postgres, a query around it reads nothing | Base           |
| **Repeats and jobs**                                                            | Keys, calls that charge, jobs, the recovery of a copy | A payment repeated, with the process killed at each step, has one effect, one charge and one job              | Data           |
| **[Other systems](https://github.com/middag-io/middag-js-framework/issues/28)** | HTTP client, mail by SMTP, signed notices, texts      | An address inside the network is refused, also after a redirect                                               | Base           |
| **People**                                                                      | Session, sign-in by OpenID, `framework-client`        | A sign-in, a refused origin and an old page, in a real browser                                                | Data           |
| **Cloudflare**                                                                  | `framework-cloudflare`                                | The tests of each interface pass in the Workers runtime                                                       | Base; the jobs |
| **Node.js**                                                                     | `framework-node`                                      | The same tests, and a process stopped in the middle loses no job                                              | Base; the jobs |
| **Tools**                                                                       | `framework-cli`                                       | One command gives the same result with a terminal and without one                                             | Base           |

Steps that need the same thing do not wait for each other. The first two and
**Other systems** have issues today. Postgres from a Worker was tried through a real Hyperdrive
with a small program, on 2026-12-22, and the packages repeat that proof before `0.2.0` leaves:
see [Providers](./docs/providers.md#databases).

## Commands

```bash
npm ci
npm run check
```

See [CONTRIBUTING.md](./CONTRIBUTING.md). Apache-2.0.
