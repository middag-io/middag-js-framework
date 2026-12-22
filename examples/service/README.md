# The example service

A small service of notes, kept in memory, that answers the same in the Workers runtime and
in Node.js. It is where a new project starts, and it is the proof that the domain of an
application does not know the provider.

**The notes live in memory**: a database arrives in a later release, and the only file that
changes is `src/data/memory.ts`.

## Run it

```bash
npm install
npm run build -w examples/service   # wrangler deploy --dry-run
```

Node.js:

```bash
cd examples/service
APP_NAME="notes" API_KEYS='[{"key":"a-key","actor":"a1","customer":"c1"}]' PORT=8080 npm start
```

Workers, locally:

```bash
cd examples/service
APP_NAME="notes" API_KEYS='[{"key":"a-key","actor":"a1","customer":"c1"}]' npm run dev
```

Then, against either of them:

```bash
curl -s localhost:8080/v1/about
curl -s -X POST localhost:8080/v1/notes \
  -H 'authorization: Bearer a-key' -H 'content-type: application/json' \
  -d '{"text":"the first note"}'
```

```json
{
  "success": true,
  "data": { "id": "…", "text": "the first note", "customerRef": "c1", "createdAt": "…" },
  "error": null
}
```

## What each folder may import

| Folder                                         | May import                               |
| ---------------------------------------------- | ---------------------------------------- |
| `src/domain`                                   | `@middag-io/framework`, and nothing else |
| `src/data`                                     | the domain, and whatever keeps the data  |
| `src/modules`                                  | the domain, the two packages, `zod`      |
| `src/app.ts`, `src/worker.ts`, `src/server.ts` | the above, and `@hono/node-server`       |

`scripts/boundaries.mjs` holds this, and the build fails when an import leaves its row. The
domain is the row that matters: it is what lets the storage change without the rules moving.

## What this example is not

- **The login is of the example only.** `API_KEYS` is a secret holding JSON, and
  `authenticate` compares the SHA-256 of the key that was sent with the SHA-256 of each key
  it knows, looking at every one of them so the answer does not say which nearly matched. A
  real service does not keep its keys like this.
- **The server is `@hono/node-server`**, a dependency of this example alone. A server of
  ours comes in a later release. `src/serve.ts` starts it and `src/server.ts` only calls
  that, so a test can start the same server on a free port.
- **It is never deployed**: `wrangler.jsonc` has no route and no account, and
  `workers_dev` is `false`.

## The routes

| Route               | Who enters | What it answers                                   |
| ------------------- | ---------- | ------------------------------------------------- |
| `GET /health`       | anybody    | `{ "status": "ok" }` while the settings are valid |
| `GET /v1/about`     | anybody    | the name of the service                           |
| `POST /v1/notes`    | a key      | the note it wrote, with `201`                     |
| `GET /v1/notes/:id` | a key      | the note, when it is of that customer             |

**A note belongs to one customer.** The note of another customer answers `404`, exactly as
one that does not exist: asking does not tell anybody which ids are taken.

## The tests

`test/answers.ts` is one list of requests and of the answers each has to give, field by
field. `test/worker.test.ts` sends them inside the Workers runtime and
`test/server.node.test.ts` sends the same ones over the network to the real server. Both use
`countingIds` and `fixedClock`, so the notes come out equal, and **the only difference the
two are allowed is the request id**. `test/domain.test.ts` runs the rules with no HTTP at
all.
