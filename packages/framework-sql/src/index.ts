export const VERSION: string = "0.0.0";

export type { Database, PostgresDatabase, Statement, StoreOptions } from "./client.js";

// Of Kysely, only what a project writes by hand. The query builder itself is reached by
// `database.query`, so that the client around it stays the one way in.
export { sql } from "kysely";
export type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";
