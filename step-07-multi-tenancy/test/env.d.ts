import type { D1Migration } from "cloudflare:test";

// Only vitest.config.ts sets this value, so the Worker itself never has it.
declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: Array<D1Migration>;
			// The tests prepare and check data with this login, which skips row-level
			// security, as the owner does in Neon. The server never can.
			ADMIN_DATABASE_URL: string;
			ADMIN_RETAILER_DATABASE_URL: string;
		}
	}
}
