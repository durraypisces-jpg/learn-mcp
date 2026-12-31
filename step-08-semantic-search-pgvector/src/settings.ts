import { z } from "zod";
import type { AskSales } from "./sales-database.ts";
import type { TenantDb } from "./tenant.ts";
import { tenantKey } from "./tenant-context.ts";
import type { Caller } from "./tenant-context.ts";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

const currencySchema = z
	.string()
	.refine((code) => CURRENCIES.has(code), "Give a real currency code, such as PKR or USD.")
	.describe("The currency code with three capital letters, such as PKR or USD");
const monthSchema = z
	.int()
	.min(1)
	.max(12)
	.describe("The month in which the financial year starts, from 1 to 12, such as 7 for July");
const thresholdSchema = z
	.number()
	.positive()
	.max(9_999_999_999)
	.multipleOf(0.01)
	.nullable()
	.describe(
		"An order of this amount or more counts as a large sale, in the company's currency. Null means no mark.",
	);

export const settingsSchema = z.object({
	currency: currencySchema,
	fiscal_year_start_month: monthSchema,
	sales_threshold: thresholdSchema,
});
export type Settings = z.infer<typeof settingsSchema>;

export const settingsChangeSchema = z
	.object({
		currency: currencySchema.optional(),
		fiscal_year_start_month: monthSchema.optional(),
		sales_threshold: thresholdSchema.optional(),
	})
	.refine((change) => Object.values(change).some((value) => value !== undefined), {
		message: "Give at least one setting to change.",
	});
export type SettingsChange = z.infer<typeof settingsChangeSchema>;

// What a company has until its admin changes something.
const USUAL: Settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null };

export async function readSettings(db: TenantDb): Promise<Settings> {
	const [row] = await db.rows(
		`SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold
		FROM company_settings WHERE org_id = $1`,
	);
	return row ? settingsSchema.parse(row) : USUAL;
}

// The currency of the company's orders, from the orders themselves. Before the
// first order, it is the one in the settings.
export async function currencyOfOrders(db: TenantDb): Promise<string> {
	const [found] = await db.rows(
		`SELECT min(currency) AS currency, count(DISTINCT currency)::int AS currencies
		FROM orders WHERE org_id = $1`,
	);
	if (Number(found?.["currencies"]) > 1) {
		throw new Error("Orders in several currencies can't be added up");
	}
	const currency = found?.["currency"];
	return typeof currency === "string" ? currency : (await readSettings(db)).currency;
}

// Creating an order and changing the currency take the same lock, so neither
// can happen in the middle of the other. It ends with the transaction, and
// other companies don't wait for it.
export async function lockCompany(db: TenantDb): Promise<void> {
	await db.rows("SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended($1::text, 6))");
}

export async function changeSettings(
	db: TenantDb,
	change: SettingsChange,
): Promise<Settings | { problem: string }> {
	await lockCompany(db);
	const old = await readSettings(db);
	const wanted: Settings = {
		currency: change.currency ?? old.currency,
		fiscal_year_start_month: change.fiscal_year_start_month ?? old.fiscal_year_start_month,
		sales_threshold:
			change.sales_threshold === undefined ? old.sales_threshold : change.sales_threshold,
	};
	if (wanted.currency !== old.currency) {
		// Product prices are plain numbers in the old currency. A new order would
		// copy them, and 1,200 rupees would become 1,200 dollars.
		const [used] = await db.rows(
			`SELECT EXISTS (SELECT FROM products WHERE org_id = $1)::int
				+ EXISTS (SELECT FROM orders WHERE org_id = $1)::int AS used`,
		);
		if (Number(used?.["used"]) > 0) {
			return {
				problem: `Nothing was changed. This company already has products or orders in ${old.currency}, and their amounts would not become right in ${wanted.currency} by changing the setting. Tell the user that the product prices need new amounts first, and that this tool can't do that.`,
			};
		}
		if (old.sales_threshold !== null && change.sales_threshold === undefined) {
			return {
				problem: `Nothing was changed. The sales threshold ${old.sales_threshold} is an amount in ${old.currency}. Ask the user for the threshold in ${wanted.currency}, or for no threshold, and give both settings together.`,
			};
		}
	}
	await db.rows(
		`INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
		VALUES ($1, $2, $3::int, $4::numeric)
		ON CONFLICT (org_id) DO UPDATE SET currency = excluded.currency,
			fiscal_year_start_month = excluded.fiscal_year_start_month,
			sales_threshold = excluded.sales_threshold
		RETURNING org_id`,
		[wanted.currency, wanted.fiscal_year_start_month, wanted.sales_threshold],
	);
	return wanted;
}

const CACHE_SECONDS = 300;

// For showing the settings. Workers KV answers fast, but its copy can be old for
// a while after a change. So nothing that saves data may use this function: it
// reads the database in its own transaction instead.
export async function showSettings(
	cache: KVNamespace,
	caller: Caller,
	fromSales: AskSales,
): Promise<Settings | null> {
	const key = tenantKey(caller, "settings");
	const cached = settingsSchema.safeParse(await cache.get(key, "json").catch(() => null));
	if (cached.success) {
		return cached.data;
	}
	const settings = await fromSales(readSettings);
	if (settings) {
		await cache
			.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS })
			.catch(() => {});
	}
	return settings;
}

// The change is already saved in the database. If clearing fails, the old copy
// is gone after five minutes at the latest.
export async function forgetSettings(cache: KVNamespace, caller: Caller): Promise<void> {
	await cache.delete(tenantKey(caller, "settings")).catch(() => {
		console.error("The settings cache was not cleared:", { orgId: caller.orgId });
	});
}
