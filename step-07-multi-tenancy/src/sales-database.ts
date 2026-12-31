import { z } from "zod";
import { forTenant } from "./tenant.ts";
import type { TenantDb } from "./tenant.ts";
import { SHARED_DATABASE } from "./tenant-context.ts";
import type { TenantContext } from "./tenant-context.ts";

// What a tool gets: a way to ask its own company's sales database. The tool
// doesn't learn which database that is. Null means "no answer from it".
export type AskSales = <T>(
	work: (db: TenantDb) => Promise<T>,
	access?: "read" | "write",
) => Promise<T | null>;

// A database error can hold a customer's data, such as the row that was refused.
// So our logs get only its code, such as 23505 for "this key already exists".
function errorCode(error: unknown): string {
	const { code } = z.object({ code: z.string() }).catch({ code: "" }).parse(error);
	return code || (error instanceof Error ? error.name : "unknown");
}

// The only place that turns a company into a database. There is no "or else the
// shared one" here: when a company's own database is missing, the request fails,
// because its orders must never land next to those of other companies.
function connectionStringOf({ tier, databaseBinding }: TenantContext, bindings: object): string {
	const isShared = databaseBinding === SHARED_DATABASE;
	const isDedicated = databaseBinding.startsWith(`${SHARED_DATABASE}_`);
	if (tier === "shared" ? !isShared : !isDedicated) {
		throw new Error(`The binding ${databaseBinding} doesn't fit the tier ${tier}`);
	}
	const database = z.object({ connectionString: z.string().min(1) });
	const found = z.object({ [databaseBinding]: database }).parse(bindings)[databaseBinding];
	if (!found) {
		throw new Error(`The binding ${databaseBinding} is missing`);
	}
	return found.connectionString;
}

export function salesDatabaseOf(tenant: TenantContext, bindings: object): AskSales {
	return async (work, access = "read") => {
		try {
			const connectionString = connectionStringOf(tenant, bindings);
			return await forTenant({ connectionString, orgId: tenant.orgId }, work, access);
		} catch (error) {
			console.error("The sales database failed:", errorCode(error), {
				orgId: tenant.orgId,
				database: tenant.databaseBinding,
			});
			return null;
		}
	};
}
