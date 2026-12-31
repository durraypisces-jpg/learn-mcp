import type { Client } from "pg";
import { z } from "zod";
import { withDatabase } from "./db.ts";

// One line of an answer, such as { customer: "City Mart", revenue: 512000 }.
export const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type Row = z.infer<typeof rowSchema>;
export const rowsSchema = z.array(rowSchema);

// Which database, and for which company. The company is always the one from the
// signed-in user's token, and never something that a tool was given.
export interface CompanyDatabase {
	connectionString: string;
	orgId: string;
}

// Runs fixed SQL. $1 is always the company, and the values start at $2.
export interface TenantDb {
	rows: (sql: string, values?: Array<string | number | null>) => Promise<Array<Row>>;
}

// READ ONLY makes the database refuse any change, even if a query had a mistake.
// REPEATABLE READ shows all the queries the data as it was at the first one.
// Otherwise an order saved in between could make a total and its parts differ.
const BEGIN = {
	read: "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
	write: "BEGIN",
};

// Tells the row-level security rules which company is asking. "true" means: for
// this transaction only. With "false" the company would stay on the connection,
// and the next request on it could see the rows of this one.
export async function setTenant(client: Client, orgId: string): Promise<void> {
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

// One transaction for one company, on a connection that is already open.
export async function runForTenant<T>(
	client: Client,
	orgId: string,
	access: keyof typeof BEGIN,
	work: (db: TenantDb) => Promise<T>,
): Promise<T> {
	await client.query(BEGIN[access]);
	try {
		await setTenant(client, orgId);
		await client.query("SET LOCAL statement_timeout = '10s'");
		const result = await work({
			rows: async (sql, values = []) =>
				rowsSchema.parse((await client.query(sql, [orgId, ...values])).rows),
		});
		await client.query("COMMIT");
		return result;
	} catch (error) {
		// Hyperdrive uses this connection again, so nothing half-done may stay on it.
		// When the connection itself is lost, Postgres undoes the work on its own.
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	}
}

// The only way from a tool to the sales data. All changes are saved together, or none.
export async function forTenant<T>(
	{ connectionString, orgId }: CompanyDatabase,
	work: (db: TenantDb) => Promise<T>,
	access: keyof typeof BEGIN = "read",
): Promise<T> {
	return withDatabase(connectionString, async (client) =>
		runForTenant(client, orgId, access, work),
	);
}
