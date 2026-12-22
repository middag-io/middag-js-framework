# MIDDAG Framework for TypeScript

An open-source base for services, tools and screens: established packages inside, interfaces
of our own outside. The domain of an application imports `@middag-io/framework` and never
sees Cloudflare, Node.js, Postgres or Hono.

| Package                                                  | Holds                                                       |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| [`@middag-io/framework`](./packages/framework)           | Errors, configuration, log, modules and events              |
| [`@middag-io/framework-hono`](./packages/framework-hono) | The HTTP adapter: closed routes, one envelope, a request id |

[`examples/service`](./examples/service) answers the same requests in Cloudflare Workers and
in Node.js. It is never published.

`0.1.0` is being built, one issue at a time, in
[the release issue](https://github.com/middag-io/middag-js-framework/issues/1). There is no
published version yet.

## The idea in five lines

1. The domain of a project imports only `@middag-io/framework`.
2. Each provider is an adapter of an interface of ours, and passes the same tests.
3. A dependency is a parameter. There is no container and nothing is discovered.
4. What does not work everywhere says so, and refuses before any effect.
5. A project uses only the packages it needs.

## Commands

```bash
npm ci
npm run check
```

See [CONTRIBUTING.md](./CONTRIBUTING.md). Apache-2.0.
