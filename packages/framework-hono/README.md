# @middag-io/framework-hono

The HTTP adapter of the MIDDAG Framework for TypeScript, over Hono: closed routes, one
envelope, a request id and health.

## It does not

- Hold a rule of an application: those live in the modules.
- Reach a database, a queue or a file: those are other packages.

`@middag-io/framework` and `hono` are peer dependencies. Apache-2.0. Today the package only
exports `VERSION`; the adapter arrives in middag-io/middag-js-framework#7.
