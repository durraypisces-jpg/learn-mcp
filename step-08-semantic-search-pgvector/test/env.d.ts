import type { D1Migration } from "cloudflare:test";
import type { PolicyFile } from "../scripts/policy-files.ts";

// Only vitest.config.ts sets this value, so the Worker itself never has it.
declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: Array<D1Migration>;
			// The files of the folder policies/, because the tests can't read files.
			TEST_POLICIES: Record<"small-shop" | "retailer", Array<PolicyFile>>;
			// The tests prepare and check data with this login, which skips row-level
			// security, as the owner does in Neon. The server never can.
			ADMIN_DATABASE_URL: string;
			ADMIN_RETAILER_DATABASE_URL: string;
		}
	}
}
