export const VERSION: string = "0.0.0";

export type {
  Barrier,
  Customers,
  Database,
  PostgresDatabase,
  Statement,
  Store,
  StoreOptions,
} from "./client.js";

// The store on D1. `openPostgres` is exported by middag-io/middag-js-framework#18.
export { openD1 } from "./d1.js";
export type { D1Answer, D1Binding, D1Options, D1Prepared } from "./d1.js";

// Of Kysely, only what a project writes by hand. The query builder itself is reached by
// `database.query`, so that the client around it stays the one way in.
export { sql } from "kysely";
export type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";
