# Providers

What works, what works with a limit and what does not work in each place where the framework runs. Cloudflare and Node.js are both places for production.

> **Draft.** There is no code yet, so **works** is what the design expects, and only [mail](#mail) and part of the [databases](#databases) were tried, on one machine. **Hyperdrive was not tested yet**: only its binding, in the local runtime, which goes straight to a local Postgres. The limits come from the documentation of each provider, and from those tests.

## The rule

1. **Every provider passes the same tests**, exported in `@middag-io/framework/testing`. An adapter written by somebody else runs them too.
2. **What it cannot do is declared in the adapter**, as a list of limits. For each one, the test asks for a refusal with `unsupported`, before any effect. A test that is only skipped fails the build.
3. **The page of the provider comes from that run**: one line for each case, with **works**, **works with a limit** or **does not work**. The build refuses a page that differs from the result.
4. **A new provider** enters with its tests and its page, or does not enter.

## Cloudflare and Node.js

| Interface        | Cloudflare                                                                                                        | Node.js                                                                                                               | In both                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Queue**        | **Works.** Queues, up to 24 hours of delay                                                                        | **Works.** `pg-boss`, on Postgres                                                                                     | A message carries only the id of the job, so no personal data is in the queue. It may arrive twice, late, out of order or never                                                                                                      |
| **Files**        | **Works.** R2                                                                                                     | **Works.** S3, or disk                                                                                                | The write appears whole or not at all. The SHA-256 is kept for bytes, and for a stream when who sends it already knows the value: a store cannot add it after the write. An existing key is refused, unless `overwrite` is asked for |
| **Cache**        | **With a limit.** KV: a change can take a minute to reach every place, and the shortest life is 60 seconds        | **With a limit.** `lru-cache`, in the memory of each process: two processes do not share it                           | It may always be empty or late                                                                                                                                                                                                       |
| **Schedule**     | **Works.** Cron Triggers, declared in `wrangler.jsonc`; a test compares the two lists                             | **Works.** The schedule of `pg-boss`                                                                                  | Always in UTC. A lease in the database stops two runs at the same time                                                                                                                                                               |
| **Mail by SMTP** | **With limits**, [below](#mail)                                                                                   | **Works**                                                                                                             | Success is `accepted`, and never "delivered"                                                                                                                                                                                         |
| **HTTP client**  | **With a limit.** `fetch` does not show the address behind a name, so the check covers the name and each redirect | **Works.** `undici` also checks the address that the name led to                                                      | A limit of time and of size is required. A write is repeated only with `idempotencyKey`                                                                                                                                              |
| **Rate limit**   | **With a limit.** The binding counts by location, in periods of 10 or 60 seconds, and is approximate              | **Works.** On Postgres, exact                                                                                         | `exact` says which one it is. A quota that is sold needs the exact one                                                                                                                                                               |
| **Log**          | **Works.** The platform adds the time                                                                             | **Works.** The line carries `time`                                                                                    | The same line and the same hidden fields                                                                                                                                                                                             |
| **Clock**        | **With a limit.** It stands still while the code computes, and moves when it waits for something                  | **Works**                                                                                                             | Never used to measure the work of the processor                                                                                                                                                                                      |
| **Stopping**     | The platform decides                                                                                              | **Works.** On `SIGTERM`, it refuses new requests, waits for the ones in course up to a limit, and closes the database | A job that was cut comes back by `recover()`                                                                                                                                                                                         |

## Databases

**Postgres is the main path in both places.** From a Worker, it goes through Hyperdrive.

**D1 has one barrier between customers: the filter.** A query written around it reads the data of everybody, and nothing stops it. It may hold several customers, with the test of two customers required for each route. **For a new service with several customers, use Postgres.**

|                                                          | Postgres from Node.js                     | Postgres from a Worker, through Hyperdrive                                                                                        | D1                                                                                     |
| -------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| State of the proof                                       | Rules tried on a local Postgres 14 and 17 | **Hyperdrive not tested yet.** The client was tried in the local runtime                                                          | Tried in the local runtime                                                             |
| `atomic()`                                               | **Works**                                 | **Works**                                                                                                                         | **Works**, by `batch()`                                                                |
| `transaction()`, to read and decide in the middle        | **Works**                                 | **Works**                                                                                                                         | **Does not work.** The type does not have it                                           |
| Second barrier between customers                         | **Works**, by row-level security          | **Works.** The customer is set inside each transaction, which is as long as Hyperdrive keeps a setting                            | **Does not work.** The filter is the whole protection                                  |
| [Users apart](./interfaces.md#the-users-of-the-database) | **Works**, one address for each           | **Works**, one Hyperdrive configuration for each                                                                                  | Does not exist                                                                         |
| Limit of time                                            | **Works.** The database stops the query   | **With a limit.** The same, and Hyperdrive ends any query at 60 seconds                                                           | **Does not work.** We stop waiting and the query goes on, so a write ends as `unknown` |
| Connection                                               | A pool for each process                   | **One for each `Context`.** A connection of another request does not answer. Hyperdrive keeps the pool                            | None                                                                                   |
| Locks of a session, `LISTEN`                             | **Works**                                 | **Does not work.** The framework uses neither                                                                                     | Does not exist                                                                         |
| Migrations                                               | The runner of `framework-sql`             | **Not from the Worker.** The same runner, from the pipeline, by a direct path to the database, because it holds a lock of session | The one of Wrangler                                                                    |

**What a Worker with Hyperdrive has to have:**

1. **No cache of queries.** By default, Hyperdrive keeps the answer of a read for 60 seconds, and a write does not clear it. The configuration turns it off.
2. **The certificate of the database checked in full**, with its authority registered in the configuration. This is not the default.
3. **The Worker placed near the database**, because each write is several trips.
4. **Its own proof before the first service:** the tests of `framework-sql` against a real Hyperdrive and the database of that service, with two customers, and the time of a read and of a write. It uses resources of the cloud, so somebody has to approve it.

## Mail

**SMTP is the adapter of both places**, in `@middag-io/framework/smtp`, over `nodemailer`. The project changes provider by changing the address and the credential. The binding of Cloudflare Email Service is an option in `framework-cloudflare`.

|                                                       | Cloudflare                                                                        | Node.js                            |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------- |
| TLS from the start, and STARTTLS                      | **Works**                                                                         | **Works**                          |
| A certificate of another name, or that is not trusted | **Refused**                                                                       | **Refused**                        |
| Who the certificate has to name                       | The host that the connection was opened with. The adapter always connects by name | The host, or `servername`          |
| The reason of a TLS failure                           | **Does not work.** Only "cannot connect" or "internal error"                      | **Works**                          |
| A certificate authority of the project itself         | **Does not work**                                                                 | **Works**                          |
| Port 25                                               | **Does not work** by default, says the platform. Use 465 or 587                   | **Works**, when the network allows |
| A server inside the address range of Cloudflare       | **Does not work**, says the platform. For Email Service, use the binding          | **Works**                          |
| Size                                                  | About 100 KiB more in the Worker, compressed                                      | Not relevant                       |

- **The credential is never sent without TLS.** If the server does not offer it, the adapter refuses.
- **One address refused among several** is `partly_accepted`, with the list of the refused ones. When all are refused, it is an error, and says whether the server asked to try later.
- **A server that says "try later"** (4xx) makes the job run again. One that refuses (5xx) ends it.
- **Mail goes by a job**, because the server may be down. The id of the message comes from the job, so a repeat carries the same one. SMTP does not remove a repeated message.
