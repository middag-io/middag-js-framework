# @middag-io/framework

The base of the MIDDAG Framework for TypeScript: errors, configuration, log, modules and
events. The domain of an application imports this package and nothing else of ours.

## It does not

- Know a provider, a web framework, a database or a runtime.
- Offer a container, a decorator or discovery: a dependency is a parameter.

## Errors and outcome

An error says what went wrong with a `code` that a script reads and a `message` that a person
may see. The failure of another system becomes an error of ours, with the original in `cause`,
which goes to the log and never to the answer. An operation says how it ended, and the outcome
follows the effects: nothing is invented.

```ts
import { AppError, done, failed, isAppError, unknown, withCleanup } from "@middag-io/framework";
import type { Effect, OperationResult } from "@middag-io/framework";

async function chargeInvoice(
  invoiceId: string,
  provider: { charge(id: string): Promise<{ receipt: string }> },
): Promise<OperationResult<{ receipt: string }>> {
  const effects: Effect[] = [];
  try {
    const { receipt } = await provider.charge(invoiceId);
    effects.push({ target: `invoice:${invoiceId}`, change: "replaced" });
    return done({ receipt }, effects);
  } catch (cause) {
    // The answer of the provider never reaches who called: it stays in the cause, for the log.
    const error = new AppError({
      kind: "dependency_failed",
      code: "charge_failed",
      message: "The payment could not be made",
      retryAfterSeconds: 30,
      cause,
    });
    // The charge may have happened, so the outcome is `unknown`, never `failed`.
    return unknown(error, effects);
  }
}

const result = await withCleanup(await chargeInvoice("7", provider), () => release(lock));

switch (result.outcome) {
  case "done":
    return result.data;
  // A MINOR of the package may add an outcome, so the default case is not optional.
  default:
    return report(result);
}
```

`JSON.stringify(error)` gives `kind`, `code`, `message` and, when they were given, `fields` and
`retryAfterSeconds`. The `cause` and the `stack` never leave by it. `isAppError(value)` knows an
error of ours even when the application loaded two copies of the package, because it reads a
mark and not `instanceof`. A `code` that is not in `snake_case` is refused with a `TypeError`.

**A structured clone is the other way out, and it does not call `toJSON`.** `postMessage`,
the RPC of a Durable Object and `structuredClone` itself copy an error by reading its own
`name`, `message`, `stack` and `cause`, whatever their enumerability. The cause of an
`AppError` is held aside and is not a property of it, so **a clone carries no cause**. It
does carry the `stack`, which no runtime lets us hold back: a stack is the shape of our
code and never a value that was received. What else a clone keeps differs by runtime —
Node.js drops `kind`, `code` and `fields`, the Workers runtime keeps them — and those are
the same fields `toJSON` shows anyway.

`ErrorKind`, `Outcome` and the change of an `Effect` can grow in a MINOR, so a `switch` over one
of them needs a default case.

## Configuration and secret

Every value comes from `loadConfig`. The first source that has a name wins, even when the
value is `null`, `false` or empty: a missing key and an empty value are different things. The
schema is of the application, from any library that follows
[Standard Schema](https://standardschema.dev/), so this package depends on none. A wrong
setting stops the service at the start, and says which name is wrong without its value.

```ts
import { fromRecord, isSecret, loadConfig } from "@middag-io/framework";
import type { Secret } from "@middag-io/framework";
import { z } from "zod";

const { values, explain } = await loadConfig({
  schema: z.object({
    port: z.number(),
    // A name in `secrets` is a `Secret` before the schema runs.
    databaseUrl: z.custom<Secret>(isSecret),
  }),
  // The first one wins.
  sources: [
    { name: "flag", read: () => new Map([["port", { value: 7070, place: "--port" }]]) },
    fromRecord("environment", { port: 8080, databaseUrl: process.env["DATABASE_URL"] }),
  ],
  secrets: ["databaseUrl"],
});

values.port; // 7070
values.databaseUrl.reveal(); // the only way to the value
`${values.databaseUrl}`; // "[redacted]", and so does JSON.stringify and the log
explain(); // [{ name: "databaseUrl", origin: "environment", overridden: [] }, ...]
```

A setting that does not pass throws one `AppError` with `kind: "not_configured"`,
`code: "config_invalid"` and, in `fields`, every path that is wrong, in alphabetical order.
What the schema library said is kept nowhere, not even in `cause`, because its message can
repeat the value it received. `explain()` says who won, over whom and where, and carries no
value, secret or not.

## The log

One line is one JSON object. `log()` never throws: a line that cannot be built is written as
`{"level","event","logFailed":true}`, and a line that nothing can write is lost in silence
rather than taking the request with it.

```ts
import { createLogger } from "@middag-io/framework";

const log = createLogger({ debug: false, time: true });

log
  .with({ requestId })
  .log("info", "receipt_sent", { invoiceId: "inv_1", email: "someone@example.com" });
// {"level":"info","event":"receipt_sent","time":"2026-12-22T10:30:00.000Z",
//  "requestId":"req_1","invoiceId":"inv_1","email":"[redacted]"}
```

`level`, `event` and the fields of `with()` win over a field of the same name. An `event` is a
stable name in `snake_case`; another text is not written, because it may carry a value: the
event becomes `invalid_event` and the line receives `"eventInvalid": true`. `debug` writes nothing unless `debug: true`.

**What is hidden, in this order.** A `Secret` is always `[redacted]`, by its type alone. Then
a name: at any depth, ignoring the case and every character that is not a letter or a number,
so `apiKey`, `api_key` and `API-KEY` are one name. The list is `token`, `secret`, `password`,
`passwd`, `pwd`, `apikey`, `privatekey`, `credential`, `authorization`, `cookie`, `sessionid`,
`signature`, `cardnumber`, `cvv`, `cvc`, `cpf`, `email` and `phone`, and `hide` adds to it and
never takes from it. Then a pattern, inside every text, including the message and the stack of
an error: `Bearer` and what follows it, a JWT, the user and the password of an address, a name
of the list with its value (`password=…`), an e-mail address, a CPF, a telephone number that
starts with `+`, and what follows the `?` of an address. **The log reads a
limited part of a long text**, twice what it writes, and leaves out the piece the limit falls
on; the patterns run on that part, and only then is it cut to what is written. So nothing is
cut in half and let out.

An error becomes its `name`, `message`, `code` when it has one, `stack` and `cause`, five
causes deep. Nothing else it carries is written. A `bigint` becomes a text, a date becomes ISO
text, a function becomes `[function]`, an object inside itself becomes `[circular]`, and
anything that throws when it is read becomes `[unreadable]`.

**What this does not catch.** A secret of no known shape under a name nobody would call
sensitive: `{ handoff: "9f2c…" }` is written as it is. A name hides a value, and a pattern
hides a shape; a value with neither is written. A text is cut at 4 KB and a line above 32 KB
keeps only `level`, `event`, the fields of `with()` and `"truncated": true`, so a value in a
line that long may be gone rather than hidden. A `Map` and a `Set` are written as `{}`.

## Modules, context, events and health

An application has parts. A module is made by a function that receives what it needs, and
that is the whole of dependency injection: no container, no decorator, no discovery.

```ts
import { createApplication, createContext, defineEvent, on } from "@middag-io/framework";

const invoicePaid = defineEvent<{ invoiceId: string }>("invoice_paid");

const billing = ({ invoices }: { invoices: Invoices }) => ({
  name: "billing",
  requires: ["accounts"],
  health: [{ name: "invoices_db", run: (signal) => invoices.ping(signal) }],
});

const support = ({ mail }: { mail: Mailer }) => ({
  name: "support",
  // It reaches billing without importing it.
  listeners: [on(invoicePaid, async ({ invoiceId }, context) => mail.receipt(invoiceId, context))],
});

const application = createApplication({
  modules: [billing({ invoices }), accounts(), support({ mail })],
});
```

A module that has to **emit** an event, and not only listen to one, is given as a function
of the events of the application it is joining — `(events) => Module` — because the events
come from the application and the application is made of the modules:

```ts
const notes =
  ({ store }: { store: Notes }) =>
  (events: Events) => ({
    name: "notes",
    routes: [/* a route that calls events.emit(invoicePaid, …, context) */],
  });
```

`createApplication` puts the modules in order — each after the ones it requires, and
otherwise where the list put it — and refuses a list that does not fit before anything runs:
a name that is not `snake_case` (`module_name_invalid`), a repeated name (`module_repeated`),
a requirement nobody has (`module_missing`), a circle (`module_circular`, with the way round)
and two health checks of the same name (`health_check_repeated`). Each is an `AppError` with
`kind: "not_configured"`. The application is frozen, and so are its lists and the lists
inside each module; the lists you pass in are copied and left as they were.

**The listeners run one after the other**, in the order of the modules, and before `emit`
returns: an event is not a queue. The first that fails stops the others and its error comes
out of `emit`. A listener that emits what it is handling, directly or through another event,
throws `event_circular`. **The chain is kept on the context**, so two requests at the same
time never see each other's.

**One `emit` at a time, in one context.** Because the chain follows the context, two emits
of the same event started together on the same context read as a circle, and the second is
refused. Inside one request, `await` an `emit` before the next; two requests, each with its
own context, run side by side as they should.

**A context cannot be changed once it is made**, and that goes for who is acting: `actor`
and `realActor` are copied and frozen, so nothing swaps them halfway through a request. The
objects you pass in are left as they were.

**A context** is made once and frozen. `correlationId` follows the same fact through other
systems and is the `requestId` when nobody gives one; it is for tracing, and no rule reads
it. `origin` is required and has no default. `realActor` is who acts in the name of `actor`,
and alone it is refused. The `log` of a context already carries the request and the
correlation.

**`health()`** runs every check together, each with a limit of five seconds. One that throws,
one that answers something else and one that does not answer in time are all `unknown`: a
doubt is never read as a success. The whole is `passed` only when every one passed, `failed`
when one failed, and `unknown` otherwise; with no check, `passed`. Nothing calls it by
itself — it is for a command or a closed route.

## The test doubles

`@middag-io/framework/testing`, and never the package itself.

```ts
import { countingIds, fixedClock, memoryLogger } from "@middag-io/framework/testing";

const clock = fixedClock("2026-12-22T10:30:00.000Z");
clock.advance(1500);
const ids = countingIds("req"); // req-1, req-2
const log = memoryLogger(); // log.lines holds each line as an object
```

`memoryLogger` is the real logger with another `write`, so what it hides is exactly what the
real one hides and a test cannot drift from it.

Apache-2.0. The rest of the parts arrive one issue at a time.
