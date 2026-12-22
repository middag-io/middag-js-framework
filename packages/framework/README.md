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

`ErrorKind`, `Outcome` and the change of an `Effect` can grow in a MINOR, so a `switch` over one
of them needs a default case.

Apache-2.0. The rest of the parts arrive one issue at a time.
