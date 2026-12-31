// Only for Better Auth's command that writes the migration:
//   npm run auth:schema
// It compares the plugins in src/auth.ts with a database. An empty database in
// memory makes it write every table, and it never touches the real one.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth.ts";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion, quality/no-chained-type-assertions -- Better Auth accepts both kinds of database, but our function asks for the real one
const empty = new DatabaseSync(":memory:") as unknown as D1Database;
export const auth = createAuth(empty, "http://localhost:5173", "not-used-to-write-a-migration-000");
