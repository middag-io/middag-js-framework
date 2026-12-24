# Interfaces

What a project imports and writes, and what changes between Cloudflare, Node.js and Postgres. What the framework is, its packages and the order of construction are in the [README](../README.md).

> **This is the design, and not a reference of code that exists.** The blocks compile together, in strict mode, but they are signatures, and the code may still show a mistake in one. **Where an open issue says something else, the issue is right**, and the pull request that closes it corrects this page.

**How to read the differences.** Postgres is the main database, in both places: Node.js reaches it directly, and a Worker through Hyperdrive. D1 exists only on Cloudflare.

## Database

Built in [release 0.2.0](https://github.com/middag-io/middag-js-framework/issues/12): the client, the customers and the users of the database. Repeats, calls that charge, jobs and the restored copy are the release after it, and have no issue yet.

What a project writes to pay an invoice: a read, a change and the job, for one customer, all or nothing.

```ts
export async function payInvoice(
  id: string,
  context: Context,
  {
    customers,
    jobs,
    clock,
  }: {
    customers: Customers<Tables>;
    jobs: Jobs;
    clock: Clock;
  },
) {
  // Only the rows of this customer
  const db = customers.for(context);
  const [invoice] = await db.run(
    db.query.selectFrom("invoice").select(["id", "total"]).where("id", "=", id),
  );
  if (!invoice)
    throw new AppError({
      kind: "not_found",
      code: "invoice_not_found",
      message: "Invoice not found",
    });
  const paid_at = clock.now().toISOString();
  await db.atomic([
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

**Whose interface is it?** The client is ours: `customers.for`, `run`, `atomic`, `expectRows` and, on Postgres, `transaction`. **The query is Kysely's, and its types appear in our interface.** The project imports only `@middag-io/framework-sql`, which exports what it needs from Kysely.

- **Why in sight:** a join, a sum or a page works with types, and people and agents already know its documentation. A language of ours would end as a query builder to maintain.
- **Cost of changing it later:** the files of `src/data/` are written again, and it is a break of `framework-sql`. The domain, the routes, the jobs and the tables do not change.

```ts
declare const statement: unique symbol;
export interface Statement {
  readonly [statement]: true;
}

export interface Database<Tables> {
  readonly query: Pick<
    Kysely<Tables>,
    "selectFrom" | "insertInto" | "updateTable" | "deleteFrom" | "with" | "fn"
  >;
  run<Q extends Compilable<unknown>>(query: Q): Promise<InferResult<Q>>;

  // All or nothing, on Postgres and on D1.
  atomic(steps: readonly (Compilable<unknown> | Statement)[]): Promise<void>;
  // Inside atomic(): undoes everything unless the query changed
  // exactly this many rows. The error is a conflict, with this
  // code or "rows_unexpected".
  expectRows(query: Compilable<unknown>, rows: number, code?: string): Statement;
}

export interface PostgresDatabase<Tables> extends Database<Tables> {
  transaction<T>(work: (tx: Database<Tables>) => Promise<T>): Promise<T>;
}
```

```ts
export interface Customers<Tables, Db extends Database<Tables> = Database<Tables>> {
  // Throws customer_required when context.customerRef is null or blank. It runs only the
  // queries it built: one of across(), or of another customer, is customer_mismatch.
  for(context: Context): Db;
  // Every table, for a job or a list of the operator. The reason
  // goes to the log.
  across(context: Context, reason: string): Db;
}
```

|                                                   | Postgres                                     | D1                                                                                   |
| ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| `atomic()`                                        | A transaction                                | `batch()`, which is a transaction too                                                |
| `transaction()`, to read and decide in the middle | Yes                                          | **Does not exist.** The type does not have it, so the mistake appears when compiling |
| `expectRows()`                                    | Counts the rows                              | A statement that fails when the count is wrong, which undoes the batch               |
| Customer                                          | The filter, and row-level security behind it | The filter only                                                                      |
| Limit of time, of the whole transaction           | The database stops the query                 | **We stop waiting, and the query goes on.** A write then ends as `unknown`           |
| Migrations                                        | The runner of `framework-sql`                | The one of Wrangler. Both read numbered `.sql` files                                 |

- **`expectRows` is not optional care.** A change that finds no row is not an error for a database, so the rest of the `atomic()` would tell of something that did not happen.
- **An `atomic()` inside a `transaction()`** is part of it: when it fails, the whole transaction is undone.
- **A job or a key of another customer is refused** inside `customers.for()`, with `customer_mismatch`, before the database. D1 has nothing behind this check.
- **A new row receives the customer by itself.** Naming another customer, or changing the customer of a row, is refused before the database.
- **Plain SQL is refused in `customers.for()`**, because the filter cannot enter it. `across()` accepts it, and its reason goes to the log. On Postgres it uses [another user of the database](#the-users-of-the-database), so a service that was not given one cannot read every customer.

### Opening the database

One call makes everything that needs a table, inside `build()`. It is where the project says which tables have no customer, and which queue announces the jobs. **It reads the database before it answers:** the users, their permissions and the tables without a policy. A project cannot forget this check, because there is no `Store` without it.

```ts
export interface Store<Db, Clients> {
  // What separates the customers in this database: row-level
  // security with users apart, with one user, or the filter alone
  readonly barrier: "users_apart" | "same_user" | "filter_only";
  readonly customers: Clients;
  readonly access: CustomerAccess;
  readonly repeats: Repeats<Db>;
  readonly paid: PaidCalls;
  readonly jobs: Jobs;
  readonly recovery: Recovery;
  // Made after the application, because it needs the code of the
  // jobs
  runner(options: RunnerOptions): JobRunner;
  // The payloads of jobs and the answers kept by Repeats
  readonly personalData: readonly PersonalDataSource[];
  readonly health: readonly HealthCheck[];
}
export interface StoreOptions {
  // Tables of the project that belong to no customer, such as
  // the currencies. Any other table without a policy stops the
  // start, with table_unprotected.
  withoutCustomer?: readonly string[];
  // Announces the jobs after each atomic()
  queue?: Queue;
  // The functions "security definer" that the project has read
  // and accepts, with their schema. Any other stops the start.
  definerFunctions?: readonly string[];
  // Refuses a database whose row says another environment
  environment?: string;
  // Of the whole transaction, with the wait for a connection
  timeoutMs: number;
  // From the configuration: opens already held, until release()
  // is written for this copy. For a copy restored in place
  restored?: { copyAt: Date; reason: string };
}
export declare function openPostgres<Tables>(
  options: StoreOptions & {
    // The address of the database; in a Worker, of Hyperdrive
    app: Secret;
    // The user of the tables of the framework
    framework: Secret | "same_user";
    // Only for a service that uses across()
    across?: Secret;
  },
): Promise<Store<PostgresDatabase<Tables>, Customers<Tables, PostgresDatabase<Tables>>>>;
export declare function openD1<Tables>(
  options: StoreOptions & { database: unknown },
): Promise<Store<Database<Tables>, Customers<Tables>>>;
// The same run for another customer. Only from a context with no
// customer: from another one, customer_mismatch.
export declare function forCustomer(context: Context, customerRef: string): Context;
// Closes what a context opened. The HTTP adapter and JobRunner
// call it; who made a context by hand calls it at the end.
export declare function endContext(context: Context): Promise<void>;
```

**On Workers, each `Context` opens its own connection.** A connection made in one request cannot be counted on in the next one: in the local runtime the request waits until its limit. On Cloudflare it [answered in the trial](./providers.md#databases), and nothing promises that it will. The client does this alone, so the `Store` can be made once.

- **It closes** when the request or the job ends, by `endContext()`, after the last byte of the answer. Nothing opens after that, also from a copy of the context. A context made by `forCustomer()` ends with the one it came from.
- **A call with no `Context`**, such as `may()`, `relay()`, `recover()`, `open()` and `purge()`, opens its own connection and closes it before it answers.

### The users of the database

Row-level security shows a user only the rows of the customer that was set. The queue has to see the jobs of all of them, before it knows whose they are. So the tables of the framework have a user of their own.

| User            | Reads and writes                                                                                   | Used by                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`app`**       | The tables of the project and of the framework, only the rows of the customer that was set         | `customers.for()`, and the code of every job                                                                                                     |
| **`framework`** | The tables of the framework, of every customer. **Permission denied in the tables of the project** | `JobRunner`, `CustomerAccess`, `Recovery`, `start()`, `find()`, `open()` and the two `purge()`. Also `Jobs`, with a context that has no customer |
| **`across`**    | Every table, of every customer                                                                     | `customers.across()`, and only when the service receives this user                                                                               |
| **The owner**   | Creates and changes the tables                                                                     | The migrations, and never the service                                                                                                            |

**How they are created.** `framework-sql` brings the file `users.sql`, which creates the users and their permissions.

1. **Once for each environment, before the first migration**, whoever has the administrator credential of the database runs it. The service and its deploy never have that credential.
2. The same person keeps the credential of each user in the secret store of the project, and gives the service only its own: `app`, `framework` and, when it is needed, `across`. In a Worker, each one is a Hyperdrive configuration.
3. The migrations run as the owner, and give the permissions of each new table.
4. The service checks its users when it starts. A wrong permission stops the start, with `database_user_unsafe`.

**When the provider does not allow new users,** the project writes `framework: "same_user"`. It is never assumed: without the second credential, the service does not start.

|                                             | Users apart                                                  | One user                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Who opens the tables of the framework       | The credential                                               | A mark that the client sets in its own transaction, and that ends with it                  |
| A query that escapes the filter             | Reads nothing                                                | Reads nothing                                                                              |
| Plain SQL of an attacker inside the service | Does not reach another customer with the credential of `app` | **Can set the mark, or another customer.** As the owner, it can also take the policies out |
| `across()`                                  | With its user                                                | Does not exist                                                                             |

In the second column, the migrations also set a mark of their own, so that they can change the rows of every customer. The service never sets it.

The second column protects from a mistake, and not from an attack. The service says so in the log each time it starts. `barrier`, in the `Store`, tells the program which one it is, so a project can refuse the mode that it does not accept.

### One customer, several customers

```ts
export interface CustomerAccess {
  // Asked before the context is created. No answer is a refusal.
  may(actor: Actor, customerRef: string): Promise<boolean>;
  list(actor: Actor): Promise<readonly string[]>;
}
```

- **On Postgres there are two barriers.** Each read and each write runs in a transaction that first sets the customer, and the policies of the table compare it. A query that escapes the filter reads nothing.
- **It refuses to start** when the user of the database can pass over the policies: a superuser, one with `BYPASSRLS`, or the owner of a table without `FORCE ROW LEVEL SECURITY`. It also refuses when a table has no policy and is not in `withoutCustomer`, when a policy that is not ours opens a table, when a foreign key between two customers does not compare the customer, and when a function `security definer` is not in `definerFunctions`.
- **On D1 there is one barrier, and the filter is the whole protection.** Several customers in one D1 are accepted, and the test with two customers, for each route, is required in the project. For a new service with several customers, [Postgres is recommended](./providers.md#databases).
- **The code of a route cannot give access to itself:** `app` only reads the access table.
- **A customer above another** is one more row in the access table. The framework has no other rule of hierarchy.

### Repeats

```ts
// Who asks and the customer come from the context. The same key
// in another operation, or on another target, is another key.
export interface RequestKey {
  key: string;
  // "invoice.pay"
  operation: string;
  // The id of what changes, or null
  target: string | null;
  bodyHash: string;
  // 24 hours when absent. "forever" for money and contract
  keepHours?: number | "forever";
  personRef?: string;
}
export type Step = Compilable<unknown> | Statement;
export interface Repeats<Db> {
  // The key, the effect and the answer in one atomic(). A repeat
  // receives the first answer, also when both arrive together.
  // The same key with another body: idempotency_conflict.
  once<T>(
    db: Db,
    request: RequestKey,
    context: Context,
    // Does not run when the key is known. It may run twice, when
    // two equal requests arrive together, so it only reads and
    // prepares: it never calls another system.
    work: () => Promise<{ steps: readonly Step[]; answer: T }>,
  ): Promise<{ answer: T; repeated: boolean }>;
  // A notice from another system, by its id. Never throws for a
  // repeat, so the project answers 200 to the three.
  received(
    db: Db,
    notice: {
      // The provider and its account
      source: string;
      eventId: string;
      bodyHash: string;
      keepDays: number | "forever";
    },
    context: Context,
    work: () => Promise<readonly Step[]>,
  ): Promise<"applied" | "repeated" | "repeated_with_other_body">;
  // Never removes a key that a job wrote while the job exists
  purge(limit: number): Promise<number>;
}
```

How a route uses each one:

```ts
const { answer } = await repeats.once(
  customers.for(context),
  {
    key,
    operation: "invoice.pay",
    target: id,
    bodyHash,
    keepHours: "forever",
  },
  context,
  async () => ({ steps: await payment(id), answer: { id } }),
);
const notice = await repeats.received(
  customers.for(context),
  { source: "pay/acct_1", eventId, bodyHash, keepDays: 30 },
  context,
  async () => payment(id),
);
if (notice === "repeated_with_other_body") context.log.log("error", "notice_changed", { eventId });
```

- **Two equal requests at the same time** both receive the first answer. The second may find the invoice already paid, and fail. So, when `work()` or the write fails, the key is read again before the error comes out.
- **Only the key means a repeat.** If it is not there, the error was a failure, and comes out.
- **A key has from 8 to 128 visible characters of ASCII.** Without one, `once()` and `intend()` answer `idempotency_key_required`; in another form, `validation_error`.
- **A key that is past its time does not hold**, even if `purge()` did not remove it yet. A key written inside a job keeps the id of that job, taken from the context.
- **There is no form in two steps**, with a key that is taken before the effect and released later. An effect that does not fit in the write of our database is a job, or a `PaidCall`.
- **A repeated answer says so.** The route adds the header `Idempotency-Replayed: true`, with `c.header()`, when `repeated` is true.
- **The answer that is kept has no secret.** One that is kept forever has only ids, states and amounts.
- **The order of the notices is of the project.** A late one must not undo a newer state: compare the version of the fact with `expectRows`, or ask the provider for the state of now.

### A call that charges

For what another system does and cannot undo. The intention is in the database before the call, so nobody has to guess whether it was made.

```ts
export type PaidState = "intended" | "done" | "refused" | "unknown";
export interface PaidCall {
  // Goes to the provider as its key, in every attempt
  id: string;
  operation: string;
  // What is being paid: the instalment, and not the invoice
  subject: string;
  state: PaidState;
  customerRef: string | null;
  providerRef: string | null;
  deadlineAt: Date;
  // Why a person has to look at it. null: nothing is missing
  attention: "no_effect" | "contradiction" | null;
}
export type Settled =
  | "settled"
  // Charged, and the effect in our database was refused
  | "settled_without_effect"
  | "repeated"
  // The provider now says another thing: done after refused, or
  // done with another providerRef
  | "contradiction";
export interface PaidWrites {
  // The change in our tables. settle() calls it, so a failure
  // while it reads does not lose the answer of the provider.
  effect?: () => Promise<readonly Step[]>;
  // Always in the same write, such as the audit. If it fails,
  // nothing is written.
  record: (settled: Settled) => readonly Statement[];
}
export interface PaidCalls {
  // Written before it returns. The same key gives the same call.
  // Another key: payment_open while one is open, already_paid
  // when it is done, and payment_contradiction until a person
  // closes one. The same key while the first call may still be
  // in the air, until deadlineAt: idempotency_in_progress.
  intend(
    call: {
      operation: string;
      subject: string;
      key: string;
      bodyHash: string;
      deadlineSeconds: number;
    },
    context: Context,
    also?: readonly Statement[],
  ): Promise<{ call: PaidCall; repeated: boolean }>;
  // With the user framework: a notice brings the id of the call,
  // and not the customer
  find(id: string): Promise<PaidCall | null>;
  // From the call, from a query or from a notice. The first one
  // to say done or refused stays.
  settle(
    id: string,
    result: {
      state: "done" | "refused" | "unknown";
      providerRef?: string;
    },
    context: Context,
    writes: PaidWrites,
  ): Promise<Settled>;
  // Unknown, intended and past the deadline, or with attention.
  // Oldest first
  open(limit: number): Promise<readonly PaidCall[]>;
  // Only for a call with attention. The person says where the
  // money is: "done", the provider has it, and the place is held;
  // "refused", it does not, or gave it back, and the place is
  // free. If the effect is refused, nothing is written: the
  // person sees the error
  close(id: string, state: "done" | "refused", context: Context, writes: PaidWrites): Promise<void>;
  // A call that the provider knows and a restored copy lost. The
  // answers are the ones of settle()
  adopt(call: Omit<PaidCall, "attention">, context: Context, writes: PaidWrites): Promise<Settled>;
}
```

```ts
const { call, repeated } = await paid.intend(
  {
    operation: "invoice.charge",
    subject: id,
    key,
    bodyHash,
    deadlineSeconds: 60,
  },
  context,
);
// It has ended: the answer is this one, and nothing is charged
if (call.state === "done" || call.state === "refused") return call;
// A repeat asks the provider first, and never charges blindly
const found = repeated ? await provider.find(call.id) : null;
const charge = found ?? (await provider.charge(call.id, total));
await paid.settle(call.id, { state: charge.state, providerRef: charge.ref }, context, {
  effect: async () => (charge.state === "done" ? payment(id) : []),
  record: () => [],
});
```

- **One open payment for each subject**, by a unique index on a column that says who holds the place: `intended`, `unknown` and `done` hold it, and `refused` frees it. `done` holds it forever, so the subject is the instalment. To charge again after a refund is another subject.
- **A charge that happened is never lost by a failure on our side.** While the provider charges, somebody can mark the invoice as paid by transfer. The effect is then refused, and the result is written without it, as `settled_without_effect`. A person decides the refund. **Any refusal of the effect counts**: `expectRows`, a unique index, a `CHECK`, `job_key_conflict`, or an error while it reads.
- **Two answers that do not agree** give `contradiction`. The first one stays, because the place of the invoice may already belong to another call, and the money is not forgotten: the call has `attention`. Until `close()`, no new charge of the same subject enters. An answer that a person already looked at is a repeat. So is `done` that only brings the `providerRef` that was missing: it is filled in, and only two different values disagree.
- **Two charges of the same instalment** can exist after a restored copy: the one that was lost, and a new one that holds the place. `adopt()` writes the lost one as a `contradiction`, without the place and without its effect. The same happens while a contradiction of that subject is open, even with the place free. A lost call that was `refused` disputes nothing, and is `settled`. If its id is already there, `adopt()` answers as `settle()`; with another subject or operation, `paid_call_mismatch`.
- **`close()` with `done` needs the place.** If another call holds it, the refusal has the codes of `intend()`: `already_paid` or `payment_open`. The person gives back the money of the call that has no place, and closes it as `refused`. If the money given back was of the other one, that one is settled and closed as `refused` first, which frees the place.
- **Each write asks for the state that it read.** When the effect is refused there are two writes, and a notice may enter between them. The second then changes no row, and the answer is compared again.
- **A call that is `unknown` or `intended` is not closed:** the person uses `settle()` with what the provider said. `close()` refuses it, with `paid_call_not_flagged`.
- **Both leave an error in the log, and stay in `open()`** until a person closes them.
- **Only a failure that passes writes nothing**, and comes out: the connection, the limit of time, or two writes at the same time. So does a `record` that fails. The call stays `intended`, and `open()` shows it after the deadline.
- **`unknown` never turns into "failed" alone, and is never purged.** A job asks the provider again, and then a person does. The route answers `504` with `outcome_unknown`.
- **If the call gets no answer**, the project settles it as `unknown`. If the process dies before that, `open()` finds it by the deadline.
- **A provider that cannot be asked** by our id does not allow this. The project then sends the call to a person.

### Jobs

`Jobs` writes and shows them, and any module can receive it. `JobRunner` runs them, and is made after the application, because it needs the code of every job.

`enqueue()` is for a job that comes from a fact, and `start()` for one that has no fact beside it. The [rules](#the-rules-of-the-queue-and-where-each-one-is) are below, each one with where it lives.

```ts
export interface Jobs {
  // Inside atomic(). To know the id before, give it in options.
  // With a key, the job may be an older one: ask withKey() after.
  enqueue<In, Out>(
    type: JobType<In, Out>,
    payload: In,
    context: Context,
    options?: {
      id?: string;
      key?: string;
      // The real thing it changes: two never run together
      exclusive?: string;
      delaySeconds?: number;
      personRef?: string;
    },
  ): Statement;
  // Alone, with no other write beside it. The only way for a job
  // that belongs to no customer
  start<In, Out>(
    type: JobType<In, Out>,
    payload: In,
    context: Context,
    options?: {
      key?: string;
      exclusive?: string;
      delaySeconds?: number;
      personRef?: string;
    },
  ): Promise<{
    // The one that exists, when the key is repeated
    jobId: string;
    result: "started" | "repeated" | "repeated_with_other_payload";
  }>;
  // The job that has the key: the new one, or the one before it
  withKey(type: string, key: string, context: Context): Promise<string | null>;
  get(id: string, context: Context): Promise<JobRecord | null>;
  list(
    filter: {
      status?: JobStatus;
      type?: string;
      after?: string;
      limit: number;
      // Every customer. The reason goes to the log
      across?: string;
    },
    context: Context,
  ): Promise<readonly JobRecord[]>;
  history(
    id: string,
    context: Context,
  ): Promise<{
    attempts: readonly JobAttempt[];
    changes: readonly JobChange[];
  }>;
  // The same id and payload, and a new deadline. Only what ended
  // badly
  repeat(id: string, context: Context, also?: readonly Statement[]): Promise<void>;
  cancel(
    id: string,
    context: Context,
    // Not called for "too_late": nothing happened
    also?: (result: "cancelled" | "requested") => readonly Statement[],
  ): Promise<"cancelled" | "requested" | "too_late">;
  // A person says how a job on hold ended
  resolve(
    id: string,
    outcome: "done" | "partly_done" | "failed",
    context: Context,
    also?: readonly Statement[],
  ): Promise<void>;
}

export interface JobRunner {
  // From the queue: claims, runs and finishes
  run(message: JobMessage, signal: AbortSignal): Promise<void>;
  // From the table to the queue: what nobody claimed
  relay(limit: number): Promise<{ sent: number; left: number }>;
  // Takes back the jobs whose worker is gone, and ends the late
  // ones.
  recover(limit: number): Promise<{ lost: number; ended: number }>;
  // By the keepDays of each type
  purge(limit: number): Promise<{ payloads: number; jobs: number }>;
  stats(): Promise<{ due: number; oldestSeconds: number | null }>;
}
export interface RunnerOptions {
  // The list of modules says which types this version knows. A
  // job of another type is left for who knows it
  application: Pick<Application, "modules" | "runJob">;
  queue: Queue;
  log: Logger;
  // A permission of the project, asked beside CustomerAccess when
  // the job acts for a person
  mayRun?(job: ClaimedJob): Promise<boolean>;
  // Only for a service that suspends customers
  suspension?: {
    isSuspended(customerRef: string): Promise<boolean>;
    // How long a job waits: 3 when absent, from 1 to 30
    limitDays?: number;
    // Required when limitDays is more than 3
    reason?: string;
  };
}

export type JobStatus = "pending" | "running" | "held" | "ended";
// Never has the payload
export interface JobRecord {
  id: string;
  type: string;
  customerRef: string | null;
  requestedBy: Actor | null;
  // Who acted in the name of requestedBy
  realActor: Actor | null;
  status: JobStatus;
  outcome: "done" | "partly_done" | "refused" | "failed" | "cancelled" | "unknown" | null;
  code: string | null;
  attempts: number;
  failures: number;
  createdAt: Date;
  deadlineAt: Date;
  // Since when it waits for a suspended customer
  suspendedAt: Date | null;
  endedAt: Date | null;
}
export interface JobAttempt {
  number: number;
  startedAt: Date;
  // null: it is running, or its worker is gone
  endedAt: Date | null;
  end: JobEnd["end"] | "lost" | null;
  code: string | null;
}
export interface JobChange {
  change: "repeated" | "cancelled" | "resolved";
  by: Actor;
  realActor: Actor | null;
  at: Date;
}
export interface ClaimedJob {
  id: string;
  type: string;
  payload: unknown;
  // Counted by the database, never by the queue
  attempt: number;
  // Written with the job, so a repeat does not lose it
  customerRef: string | null;
  requestedBy: Actor | null;
  realActor: Actor | null;
  correlationId: string;
  // Asks the table: has a person asked to cancel?
  cancelRequested(): Promise<boolean>;
}
```

How the parts meet, with no circle:

```ts
const store = await openPostgres<Tables>({
  app: config.appDatabase,
  framework: config.frameworkDatabase,
  withoutCustomer: ["currency"],
  queue,
  timeoutMs: 5_000,
});
const application = createApplication({
  modules: [billingModule(store)],
});
const runner = store.runner({ application, queue, log });
```

- **A repeated job does not undo the fact.** `enqueue()` with a key that is already there keeps the first job, and the fact stays: asking twice for a receipt cannot undo the payment. **The same key with another payload** is a mistake in the code: `job_key_conflict`, and it does undo the fact. The payloads are compared in one form, with the fields in order. When the payload was already purged, the job that exists stays.
- **`keyScope` says how long a key holds.** `"record"`: while the job exists, for what happens once, as a receipt. `"pending"`: until it starts to run, for what repeats, as a synchronization.
- **A job with no customer** enters by `start()`, with the user `framework`. A context with no customer reaches only these jobs, in every function of `Jobs`: without that, one of them on hold would have nobody to resolve it. The route that gives this context is of whoever operates the service, and never of a customer. In the table, its customer is a fixed value, and never null: a unique index accepts two nulls, and the key would not hold.
- **A notice whose customer is not known yet** also enters by `start()`, with the id of the event as the key, and the route answers `200` to the three results. `repeated_with_other_payload` changes nothing and raises an alert. The job finds the call by `paid.find()`, and goes on with `forCustomer(context, call.customerRef)`.
- **`recover()` needs no code of the job.** What it has to know, `onLost` and the limits of time, is written in the row when the job is created.
- **A deploy does not cancel a job.** The `signal` of a job stops for three reasons: the process is ending, the time is over, or a person asked to cancel. `cancelRequested()` says if it was the person. A job that answers `stopped` when nobody asked goes back to wait. If the process was ending, that does not count as a failure; if the time was over, it does, or a job that is always late would run until its deadline. This holds for a type with `hold` too: a code that answers `stopped` knows that nothing was left in the air.
- **A job that charges and runs again too early waits.** `idempotency_in_progress` becomes `later`, and not a failure or a stop.
- **The limit that counts is the one in the table.** Queues and `pg-boss` also count, and theirs is only a ceiling above ours.
- **The job of a suspended customer waits, and has an end.** Before it runs a job with `wait`, `run()` asks `isSuspended()`. If the answer is yes, the job goes back to `pending`, with the code `customer_suspended`, and is asked again within 15 minutes. This is not a failure, and `deadlineSeconds` does not run during the wait. When the customer is back, the job runs. **Past the limit, it ends as `cancelled` with `suspension_limit`**, and the customer sees it in the `JobRecord` and can ask again. A job that is already running is not stopped. When `isSuspended()` fails, the job waits as `later`, and does not run.
- **The limit belongs to the service**, and the framework refuses to start with more than 30 days, or with more than 3 and no `reason`: `suspension_limit_invalid`. A service that suspends nobody leaves `suspension` out, and every job runs.
- **Two jobs with the same `exclusive`** never run at the same time. The second goes back to wait, and that does not count as a failure. A job on hold is not running, so it does not keep the place. For a charge, what keeps it is the subject of the `PaidCall`.
- **A job on hold says how far it went:** `held_no_intent`, when it never called `intend()`, and `held_with_intent`. In a type that only charges by `PaidCalls`, the first one is safe to repeat. The way is `resolve("failed")` and then `repeat()`, which refuses a job on hold.
- **`also`** puts more writes in the same transaction as the change, such as a record of who asked for it. In a context with no customer, the user is `framework`, which cannot write in the tables of the project. A table that receives this record gives it `INSERT`, and only for rows with no customer.
- **What a person cannot do has a code:** `job_not_repeatable`, `job_payload_gone`, `job_replaced`, when a newer job has the key, and `job_not_held`.
- **This is not an audit.** The history of a job says who changed the job, and nothing about the rest of the application. The `README.md` says so.

#### The rules of the queue, and where each one is

| Rule                              | Where it is here                                                                                                                                                                                                                                                                                                                                                                                                                  | Whose work                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Written with the fact             | `enqueue()`, inside `atomic()`. `JobMessage` has only the id                                                                                                                                                                                                                                                                                                                                                                      | The framework                                                   |
| The job reads the fact            | The row of the job is undone with the fact, and a message with no row is discarded, with a line in the log                                                                                                                                                                                                                                                                                                                        | The framework; the code of the job still reads the state of now |
| Announced again                   | After the commit, `atomic()` sends the ids. If that fails, the write stays. `relay()`, on a schedule, announces what nobody claimed                                                                                                                                                                                                                                                                                               | The framework; the project declares the schedule                |
| A durable place for what failed   | The table of the jobs, checked when the `Store` opens. `list()` and `repeat()`                                                                                                                                                                                                                                                                                                                                                    | The framework                                                   |
| Every job ends                    | `maxFailures` and `deadlineSeconds`, both required. `recover()` ends the late ones                                                                                                                                                                                                                                                                                                                                                | The type declares                                               |
| Repeat or hold                    | `onLost`, required and with no default                                                                                                                                                                                                                                                                                                                                                                                            | The type declares                                               |
| The intention before the effect   | The attempt is written before the code runs, and `PaidCalls.intend()` before the call. In a type with `hold`, **an attempt with no end, an unforeseen error and the limit of time all stop the job**, unless the code answered `stopped`. When a person repeats it, `intend()` gives the same call, and the code asks the provider first                                                                                          | The framework; the code of the job uses `intend()`              |
| One worker at a time              | `run()` claims with one write, and only that attempt writes the end                                                                                                                                                                                                                                                                                                                                                               | The framework                                                   |
| The effect has a key              | The id of the job and the name of the effect                                                                                                                                                                                                                                                                                                                                                                                      | The code of the job                                             |
| Access checked when it runs       | `actsFor`, required. With `person`, `CustomerAccess.may()` and `mayRun()` are asked, for `requestedBy` and, when there is one, for `realActor` too. With nobody in `requestedBy`, the job is refused when it is created, with `job_person_missing`. In a job with no customer, only `mayRun()` can answer, and without it the job is refused. A refusal ends as `refused`, and the customer sees `access_lost` in the `JobRecord` | The type declares                                               |
| Who asked, and never a permission | `requestedBy`, `realActor` and `customerRef`. A `Secret` in the payload is refused, with `job_payload_not_json`                                                                                                                                                                                                                                                                                                                   | The framework                                                   |
| No raw error; a period; erasure   | The tables keep only a `code`, which is `internal_error` for what was not foreseen. `keepDays` and `personRef`                                                                                                                                                                                                                                                                                                                    | The framework                                                   |

### After a restored copy

A copy of yesterday does not know what was paid or erased today. So it is checked first, and opened after. This is what the framework gives to do it.

```ts
export interface Recovery {
  // The first step on the restored copy, before any service uses
  // it. copyAt: the time of the copy
  hold(copy: { copyAt: Date; reason: string }, context: Context): Promise<void>;
  // since: when the hold began, written by the database
  status(): Promise<{
    copyAt: Date;
    since: Date;
    reason: string;
  } | null>;
  release(
    context: Context,
    options: {
      // The period that a person compared with the provider. It
      // starts at copyAt or before, and ends between since and now:
      // payments_not_checked. If the database has a PaidCall,
      // "does_not_charge" is refused too
      payments: { from: Date; to: Date } | "does_not_charge";
      // Without it, paid_calls_open while open() is not empty
      acceptOpen?: string;
      also?: readonly Statement[];
    },
  ): Promise<void>;
}
```

1. **Who restores the copy holds it**, by the command of `framework-sql`, before the service reaches it. The program cannot find out alone that a database is a copy. **When the copy is restored over the same database**, as D1 does, the restore also erases the `hold()`. The service is then published first with `restored`, from the configuration, and only after that is the copy restored. Each write then looks for the release of that copy, so a service that was already open is held too. A new restore asks for the new `copyAt`.
2. **The people who had been erased are erased again, before anybody uses the service**, from a list of codes, with no name, that is kept outside the database.
3. **A service that does not charge is released here.** One that charges opens for reading. While it is held, reads work. Every `atomic()` and `transaction()` is refused with `writes_on_hold`, which answers `503`, and no job runs. Only these write: `settle()`, `adopt()` and `close()`, with their effect, which may create a job; `cancel()` and `resolve()`, for a job that had already run after the copy; and `erasePerson()`. The context that it gives to each `PersonalDataSource` may write, and no other.
4. **A service that charges compares the calls with the provider**, by the id of each one. What the copy lost enters by `adopt()`, with its effect, so the invoice is paid too; what is open is asked and settled. **An empty `open()` proves nothing:** a charge made after the copy is not in it. So `release()` asks for the period that a person compared.
5. **A person releases it.** From there the jobs run again.

## The other interfaces, in one line each

```ts
await queue.send({ id: jobId }, { delaySeconds: 60 });
await files.put("receipts/inv_1.pdf", pdf, {
  contentType: "application/pdf",
  size: pdf.length,
});
// null when absent
const prices = await cache.for("shared").get("prices", z.array(z.number()));
const drafts: Schedule = {
  name: "drafts",
  cron: "0 3 * * *",
  run: (c) => removeDrafts(clock.now(), c),
};
const { outcome } = await mailer.send({
  id: "receipt-inv_1",
  from,
  to,
  subject,
  text,
});
const answer = await http.request({
  method: "POST",
  url,
  headers: { authorization: key },
  body,
  timeoutMs: 5_000,
  maxResponseBytes: 65_536,
  idempotencyKey: "inv_1",
});
logger.with({ requestId }).log("info", "receipt_sent", { invoiceId: "inv_1" });
clock.now();
```

What changes from one provider to the other, and what does not work in each one, is in [Providers](./providers.md).

### Signatures

```ts
// In is what enqueue() receives and the table keeps, in JSON.
// Out is what the code receives, after the schema.
export interface JobType<In, Out = In> {
  readonly name: string;
  readonly schema: StandardSchemaV1<In, Out>;
  // Asking to run later does not count as a failure
  readonly maxFailures: number;
  // The wait after each failure. The last one repeats
  readonly retrySeconds: readonly number[];
  readonly timeoutSeconds: number;
  // From the creation, or from the last repeat. After it, the job
  // does not start
  readonly deadlineSeconds: number;
  // When the worker disappears: run again, or wait for a person.
  // With "hold", an error that the code did not foresee and the
  // limit of time also wait for a person.
  readonly onLost: "retry" | "hold";
  // "person": the access of who asked is checked when it runs.
  // "service": it is owed anyway, such as a receipt.
  readonly actsFor: "person" | "service";
  // While the customer is suspended. "wait": it serves the
  // customer. "continue": a charge or a notice, which goes on.
  readonly whenSuspended: "wait" | "continue";
  // Until when a key holds: the job exists, or it starts to run
  readonly keyScope: "record" | "pending";
  // Whether the payload has personal data
  readonly personal: boolean;
  // After the end. The payload never stays longer than the record
  readonly keepDays: { payload: number; record: number };
}
export declare function defineJob<In, Out>(type: JobType<In, Out>): JobType<In, Out>;
export interface JobMessage {
  id: string;
}
export type JobEnd =
  | { end: "done" }
  | { end: "partly_done"; code: string }
  // The code knows that nothing happened, or that repeating is
  // safe. An error that it did not foresee also ends like this,
  // unless the type says "hold"
  | { end: "failed"; code: string }
  // Repeating does not help
  | { end: "refused"; code: string }
  // Not yet. Does not count as a failure
  | { end: "later"; seconds: number; code: string }
  // Nobody knows if it happened: waits for a person
  | { end: "hold"; code: string }
  // Obeyed a request to cancel. If nobody asked, it is "later"
  | { end: "stopped" };
export interface JobHandler {
  readonly type: JobType<unknown, unknown>;
  run(job: ClaimedJob, context: Context): Promise<JobEnd>;
}
export interface JobContext extends Context {
  jobId: string;
  attempt: number;
  cancelRequested(): Promise<boolean>;
}
export declare function handle<In, Out>(
  type: JobType<In, Out>,
  // Returning nothing is the same as "done"
  run: (payload: Out, context: JobContext) => Promise<JobEnd | void>,
): JobHandler;

export interface Queue {
  readonly maxDelaySeconds: number;
  send(message: JobMessage, options?: { delaySeconds?: number }): Promise<void>;
}
```

- **The payload is checked twice:** in `enqueue()`, and again before the code runs, because an old job can meet a new schema.
- **What does not survive JSON is refused** in `enqueue()`, with `job_payload_not_json`: a `Date`, for example. The project sends a text, and the schema turns it into a date.
- **A schema that answers with a promise is refused** by `enqueue()`, with `job_schema_async`, because the job is made inside a write.

```ts
// UTC, 5 fields
export interface Schedule {
  name: string;
  cron: string;
  run(context: Context): Promise<void>;
}
export interface Leases {
  // Runs only if nobody else holds the name; null when somebody
  // does.
  run<T>(
    name: string,
    seconds: number,
    work: (lease: {
      signal: AbortSignal;
      // Inside atomic(): undoes the write if the lease was lost
      held: Statement;
    }) => Promise<T>,
  ): Promise<{ value: T } | null>;
}
```

**A lease has an end,** so a process that froze can wake up after another one took its place. In our database, `held` in the `atomic()` refuses its write. An effect in another system has no such guard, and needs a key.

```ts
export interface StoredFile {
  key: string;
  size: number;
  // null: a stream was written with no sha256 in the options
  sha256: string | null;
  contentType: string;
  modifiedAt: Date;
}
export interface Files {
  put(
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    options: {
      contentType: string;
      size: number;
      // Checked by the store. Calculated when the body is bytes;
      // for a stream, only who has the file can know it before.
      sha256?: string;
      // false: an existing key is refused with conflict
      overwrite?: boolean;
    },
  ): Promise<StoredFile>;
  get(key: string): Promise<{
    file: StoredFile;
    body: ReadableStream<Uint8Array>;
  } | null>;
  head(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
  list(
    prefix: string,
    cursor?: string,
  ): Promise<{
    files: readonly StoredFile[];
    cursor: string | null;
  }>;
}
```

```ts
export interface Cache {
  // "shared" is written on purpose; a customer entry never
  // answers another one.
  for(scope: { customerRef: string } | "shared"): {
    get<S extends StandardSchemaV1>(
      key: string,
      schema: S,
    ): Promise<StandardSchemaV1.InferOutput<S> | null>;
    set(key: string, value: unknown, seconds: number): Promise<void>;
    delete(key: string): Promise<void>;
  };
}
export interface RateLimiter {
  readonly exact: boolean;
  take(
    key: string,
    // When the limiter itself fails, each route says what happens:
    // "allow", the default, when the limit is a reinforcement;
    // "refuse", when it is the main protection
    options?: { whenBroken?: "allow" | "refuse" },
  ): Promise<{ allowed: boolean; retryAfterSeconds?: number }>;
}
```

```ts
export interface HttpClient {
  request(input: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    url: string;
    headers?: Record<string, string | Secret>;
    body?: string | Uint8Array;
    // Required: every wait has a limit
    timeoutMs: number;
    maxResponseBytes: number;
    // Without it, a write is never repeated
    idempotencyKey?: string;
    signal?: AbortSignal;
  }): Promise<{
    status: number;
    headers: Headers;
    body: Uint8Array;
  }>;
}
// What makes one exchange. fetchTransport() is for Workers, and
// nodeTransport(), in /http-node, also checks the address
export interface HttpTransport {
  send(request: {
    url: URL;
    method: string;
    headers: Headers;
    body?: string | Uint8Array;
    signal: AbortSignal;
    // The host is in the list that the project trusts
    allowed: boolean;
  }): Promise<{
    status: number;
    headers: Headers;
    body: ReadableStream<Uint8Array> | null;
  }>;
}
// In /notices. A notice in the format of Standard Webhooks
export declare function checkNotice(input: {
  headers: Headers;
  rawBody: Uint8Array;
  // More than one while a key is being changed
  secrets: readonly Secret[];
  clock: Clock;
  toleranceSeconds?: number;
}): Promise<{ id: string; sentAt: Date }>;
export interface Mailer {
  send(message: {
    id: string;
    to: readonly string[];
    from: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
  }): Promise<{
    outcome: "accepted" | "partly_accepted" | "unknown";
    // later: the server asked to try again
    refused: readonly { address: string; later: boolean }[];
  }>;
}
// Only the shape. No release has it yet: the framework keeps no
// password, and a person signs in at a provider
export interface PasswordHasher {
  hash(password: Secret): Promise<string>;
  verify(password: Secret, hash: string): Promise<{ ok: boolean; rehash: boolean }>;
}
export interface Translator {
  t(key: string, values?: Record<string, string | number>): string;
  readonly locale: string;
}
```

```ts
export type LogLevel = "debug" | "info" | "warn" | "error";
export interface Logger {
  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void;
  with(fields: Record<string, unknown>): Logger;
}
export interface Clock {
  now(): Date;
}
export interface Ids {
  next(): string;
}
```

## Errors and outcome

```ts
export type ErrorKind =
  | "invalid"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "unsupported"
  | "not_configured"
  | "dependency_failed"
  | "outcome_unknown"
  | "partly_done"
  | "unavailable"
  | "internal";

export declare class AppError extends Error {
  constructor(options: {
    kind: ErrorKind;
    // snake_case, stable
    code: string;
    // Safe to show
    message: string;
    // Paths of invalid fields, never values
    fields?: readonly string[];
    retryAfterSeconds?: number;
    // Goes to the log, never to the answer
    cause?: unknown;
  });
  readonly kind: ErrorKind;
  readonly code: string;
  readonly fields?: readonly string[];
  readonly retryAfterSeconds?: number;
}

export type Outcome =
  "done" | "partly_done" | "refused" | "failed" | "cancelled" | "accepted" | "unknown";

export interface Effect {
  target: string;
  change: "created" | "replaced" | "unchanged" | "skipped" | "collided" | "removed" | "failed";
}

export interface OperationResult<T> {
  outcome: Outcome;
  data: T | null;
  effects: readonly Effect[];
  // Never change the outcome
  warnings: readonly { code: string; message: string }[];
  // The main one first, then the cleanup
  errors: readonly { code: string; message: string }[];
}
```

**In the answer of the API,** the envelope does not change. `dependency_failed` answers `502`; `outcome_unknown`, `504`; `unavailable`, `503`; `partly_done`, `500`, each with its own `code`. `accepted` answers `202`, with the id to follow. The codes of the HTTP adapter are in [its issue](https://github.com/middag-io/middag-js-framework/issues/7).

**Some lists can grow in a MINOR:** `ErrorKind`, `Outcome`, the change of an `Effect`, `JobStatus`, the outcome of a `JobRecord`, the end of a `JobAttempt`, `PaidState`, `Settled` and `Origin`. So a `switch` over one of them needs a default case, and the comparison of the contracts accepts a new value only in these. In any other list, a new value is a break.

## Configuration and secret

```ts
export interface Secret {
  // The only way to the value
  reveal(): string;
  toString(): "[redacted]";
  toJSON(): "[redacted]";
}

// Where the value lives, such as an address in a vault
export interface SecretRef {
  readonly ref: string;
}
export interface SecretReader {
  read(ref: SecretRef, signal: AbortSignal): Promise<Secret>;
}

export interface ConfigSource {
  // "flag", "environment", "project file"
  name: string;
  read(): ReadonlyMap<string, { value: unknown; place?: string }>;
}

export interface LoadedConfig<T> {
  values: T;
  explain(): readonly {
    name: string;
    origin: string;
    place?: string;
    overridden: readonly { origin: string; place?: string }[];
  }[];
}

export declare function loadConfig<S extends StandardSchemaV1>(options: {
  schema: S;
  // The first one wins
  sources: readonly ConfigSource[];
  // These names become Secret before the schema runs
  secrets?: readonly string[];
}): Promise<LoadedConfig<StandardSchemaV1.InferOutput<S>>>;
```

A value that is missing, `null`, `false`, an empty text, an empty list and an empty map are six different things. The schema can come from any library that follows [Standard Schema](https://standardschema.dev/), as `zod` does, so `@middag-io/framework` depends on none.

## Context and modules

```ts
export interface Actor {
  type: "person" | "system" | "job";
  id: string;
}
// Where the request or the run began
export type Origin = "web" | "api" | "cli" | "job" | "schedule" | "system";
export interface Context {
  // New for each request or run
  requestId: string;
  // The same in every system the fact goes through.
  // For tracing only.
  correlationId: string;
  origin: Origin;
  actor: Actor | null;
  // Who acts in the name of actor
  realActor?: Actor;
  customerRef: string | null;
  log: Logger;
  signal: AbortSignal;
}
// For a job, a schedule, a command or a test. In a request, the
// adapter makes it.
export declare function createContext(options: {
  requestId: string;
  correlationId?: string;
  origin: Origin;
  log: Logger;
  actor?: Actor | null;
  realActor?: Actor;
  customerRef?: string | null;
  signal?: AbortSignal;
}): Context;
```

```ts
export interface EventType<P> {
  readonly name: string;
  readonly _payload?: P;
}
export declare function defineEvent<P>(name: string): EventType<P>;
export interface Events {
  // The listeners run one after the other, in the order of the
  // modules. The first that fails stops the others, and its error
  // comes out of here.
  emit<P>(event: EventType<P>, payload: P, context: Context): Promise<void>;
}

export interface Listener {
  event: string;
  run(payload: unknown, context: Context): Promise<void>;
}
export declare function on<P>(
  event: EventType<P>,
  run: (payload: P, context: Context) => Promise<void>,
): Listener;

export interface Module<Routes = unknown> {
  name: string;
  requires?: readonly string[];
  routes?: readonly Routes[];
  listeners?: readonly Listener[];
  jobs?: readonly JobHandler[];
  schedules?: readonly Schedule[];
  personalData?: readonly PersonalDataSource[];
  health?: readonly HealthCheck[];
}

export interface Application<Routes = unknown> {
  // In dependency order
  readonly modules: readonly Module<Routes>[];
  readonly routes: readonly Routes[];
  readonly events: Events;
  runJob(job: ClaimedJob, context: Context): Promise<JobEnd>;
  runSchedule(name: string, context: Context): Promise<void>;
  health(signal: AbortSignal): Promise<{
    status: "passed" | "failed" | "unknown";
    checks: Readonly<Record<string, "passed" | "failed" | "unknown">>;
  }>;
  // Every source of every module. One that fails does not stop
  // the others, and is in the answer.
  exportPerson(
    personRef: string,
    context: Context,
  ): Promise<OperationResult<Readonly<Record<string, unknown>>>>;
  erasePerson(
    personRef: string,
    context: Context,
  ): Promise<OperationResult<Readonly<Record<string, Erased>>>>;
}
export declare function createApplication<Routes>(options: {
  modules: readonly Module<Routes>[];
  // Throws not_configured on a missing, repeated or circular module
}): Application<Routes>;
```

A module is made by a function that receives what it needs, such as `billingModule({ customers, jobs, mailer })`. That is the whole of dependency injection.

## The routes

`@middag-io/framework-hono` puts the application behind HTTP. **A route always says who enters:** without `access`, it does not compile.

```ts
export type Access =
  | "public"
  // Anyone who was identified
  | "authenticated"
  // A permission: false answers 403
  | ((context: Context) => boolean | Promise<boolean>);

export type Out<S> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : undefined;
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
declare const routed: unique symbol;
// Made only by route()
export interface Route {
  readonly [routed]: true;
  readonly method: Method;
  readonly path: string;
  readonly access: Access;
}
export declare function route<
  P extends StandardSchemaV1 | undefined = undefined,
  Q extends StandardSchemaV1 | undefined = undefined,
  B extends StandardSchemaV1 | undefined = undefined,
>(options: {
  method: Method;
  path: string;
  access: Access;
  params?: P;
  query?: Q;
  // JSON only
  body?: B;
  // Asks for rawBody with no schema, for a signed notice
  raw?: true;
  run(
    input: {
      params: Out<P>;
      query: Out<Q>;
      body: Out<B>;
      // The exact bytes received, with body or raw. If not, null
      rawBody: Uint8Array | null;
    },
    context: Context,
    // The way out to Hono, for a file or a stream
    c: HonoContext,
  ): Promise<unknown>;
}): Route;
// Returned by run(), when the status is not 200
export declare function reply(status: 200 | 201 | 202, data: unknown): unknown;

export interface Identity {
  actor: Actor;
  realActor?: Actor;
  customerRef: string | null;
  // "web" for a session, "api" for a key
  origin: "web" | "api";
  // Written in every answer of that closed route, the errors after
  // the identification included. The session uses it to say which
  // person and customer the answer is about
  headers?: Readonly<Record<string, string>>;
}
// null: nobody was identified, and a closed route answers 401
export type Authenticate = (request: Request, signal: AbortSignal) => Promise<Identity | null>;

// A project adds what else it needs, such as its JobRunner
export interface Built {
  application: Application<Route>;
  authenticate?: Authenticate;
}
export declare function createHttpApp<Bindings extends object, Config, App extends Built>(options: {
  config(bindings: Bindings): Promise<LoadedConfig<Config>>;
  // Once for each bindings. Sign-in is made here too, because it
  // may need the database.
  build(config: Config, bindings: Bindings): Promise<App>;
  report?(error: unknown, context: Context): void;
  // Somebody who was identified received a 403 from the access of
  // a route. The path is the declared one, with no value. A
  // failure here goes to the log, and the answer does not change
  refused?(context: Context, route: { method: Method; path: string }): void | Promise<void>;
  log: Logger;
  ids?: Ids;
  // Read only when named
  correlationHeader?: string;
  // 1 MiB when absent
  maxBodyBytes?: number;
}): {
  // What build() made for these bindings, the same that fetch
  // uses. For the queue, the schedule and a command. Throws when
  // the configuration is wrong.
  start(bindings: Bindings): Promise<App>;
  fetch(request: Request, bindings: Bindings, execution?: unknown): Promise<Response>;
};
```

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

The queue and the schedules of a Worker reach the same application by `start()`:

```ts
const app = createHttpApp({ log, config: load, build });
const worker = {
  fetch: app.fetch,
  async queue(batch: Batch, bindings: Bindings) {
    const { runner } = await app.start(bindings);
    for (const message of batch.messages) await runner.run(message.body, stopping);
  },
};
```

**Each request goes in this order:** the request id; the configuration, which answers `503` while it is wrong; the route, `404`; who is asking, `401`; the permission, `403`; the input, `400`; and then `run()`. So nobody learns what is wrong with an input before being allowed to send it.

- **`GET /health` stops after the configuration.** It answers `200` when that is valid, needs no credential and never calls `build()` nor a check of a module, so nobody can make the database work from outside. `application.health()` runs the checks, for a command or for a closed route of the project.
- **`rawBody` has the exact bytes**, for the signature of a notice and for the `bodyHash` of `Repeats`, which is their SHA-256. `maxBodyBytes` holds with `body` and with `raw`. A route with neither receives the stream by `c`, and has to limit it.
- **The `signal` of the context** stops when who called a `GET` leaves. In the other methods it does not stop: a payment cut in the middle is worse than an answer that nobody reads. **On Workers this has an end:** the platform may cancel a request whose caller left, and the adapter asks for more time with `waitUntil()`, which gives [up to 30 seconds](https://developers.cloudflare.com/workers/platform/limits/). What takes longer is a job. The limit of time is of each wait.
- **A header set with `c.header()`** goes in the answer of the envelope.
- **`HEAD`** answers as the `GET` of the same path, with no body.

**An error becomes an answer in one place.** The adapter reads `kind`, `code`, `message`, `fields` and `retryAfterSeconds` of the `AppError`. Any other error answers `500` with `internal_error`, and nothing of the original. `401` is `unauthorized`, and `fields` has only the path inside the input, such as `contact.email`.

**The `Context` of a public route** has no `actor`, and its origin is `api`.

## An operation with a plan

For a command, for an automation, and for any change that a person has to see first.

```ts
export interface HealthCheck {
  name: string;
  run(signal: AbortSignal): Promise<"passed" | "failed" | "unknown">;
}
export interface ErrorReporter {
  report(error: unknown, context: Context): void;
}
export interface Metrics {
  count(name: string, value?: number, tags?: Record<string, string>): void;
  time(name: string, ms: number, tags?: Record<string, string>): void;
}
export interface Alerts {
  send(alert: {
    severity: "p1" | "p2" | "p3" | "p4" | "p5";
    code: string;
    summary: string;
  }): Promise<void>;
}

export type Risk = "none" | "changes" | "destroys";
export interface Operation<I, P, R> {
  name: string;
  // Declared; the plan can only raise it
  risk: Risk;
  // No effect
  plan(input: I, context: Context): Promise<{ state: P; effects: readonly Effect[]; risk: Risk }>;
  run(
    plan: { state: P; effects: readonly Effect[] },
    context: Context,
  ): Promise<OperationResult<R>>;
}
export interface Destination {
  declared: { account: string; environment: string };
  reached(signal: AbortSignal): Promise<{ account: string; environment: string }>;
}
// Throws destination_mismatch
export declare function confirmDestination(
  destination: Destination,
  signal: AbortSignal,
): Promise<void>;
export type Confirmation = { kind: "none" } | { kind: "yes" } | { kind: "target"; name: string };
export declare function requiredConfirmation(
  risk: Risk,
  target: { name: string; production: boolean },
): Confirmation;
```

```ts
export interface PersonalDataSource {
  name: string;
  export(personRef: string, context: Context): Promise<unknown>;
  erase(personRef: string, context: Context): Promise<Erased>;
}
export interface Erased {
  erased: number;
  kept: readonly { reason: string; count: number }[];
}
```

**The framework erases what it keeps itself:** the payload of the jobs and the answers of `Repeats` that were written with that `personRef`. The project puts `store.personalData` in one of its modules. It reaches the jobs in every state: one that is pending is cancelled, with `person_erased`; one that is running is asked to cancel, and its payload goes at the end; one on hold loses the payload, and a person can still resolve it. The answer of a key is erased and the key stays, so a repeat does not run again: it receives `idempotency_answer_erased`. **It erases in the customer of the context.** For a person in several customers, the project calls it once for each.

## The common rules, and where each one appears

The rules that every package follows, when they change a type or an adapter.

| Rule                                                  | Where it is                                                                                                                                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An outcome is never invented                          | `Outcome`. A type cannot say "done" without saying which effects happened                                                                                                              |
| Success is checked after the effect                   | `HealthCheck`, with three answers, and the check that ends an `Operation`                                                                                                              |
| The failure of another system becomes a cause of ours | `AppError` with `dependency_failed`. The raw answer never reaches who called, and its body never reaches the log, which keeps the message and the cause, with what is sensitive hidden |
| Every wait has a limit                                | `timeoutMs`, required in `HttpClient` and in the creation of each adapter; `timeoutSeconds` in each job; `signal` in the context. Reaching it has the code `deadline_exceeded`         |
| Nothing changes path in silence                       | The adapter declares its limits, and refuses with `unsupported` before any effect                                                                                                      |
| The destination is confirmed before the effect        | `confirmDestination`. A database says which environment it is, in a row that the first migration writes                                                                                |
| Outside production, what is of production is refused  | The same check, when the application starts                                                                                                                                            |
| A secret has a type of its own                        | `Secret`, which prints `[redacted]`, and `SecretRef`, which is only the address                                                                                                        |
| Absent is not empty                                   | `ConfigSource.read` gives a map: a missing key is absent, and everything else is a value                                                                                               |
| A write loses nothing                                 | `Files.put`, `expectRows`                                                                                                                                                              |
| What outlives the run has an owner and an end         | The record of the job, written before it is sent, with attempts and a limit of time                                                                                                    |
| Two changes to the same thing never run together      | `exclusive` in a job, and `Leases` for a schedule, with `held` in the write                                                                                                            |
| A cache never decides                                 | `Cache` asks for a customer or for `"shared"`, checks each entry with a schema, and answers `null` when in doubt. A `Secret` is refused                                                |
