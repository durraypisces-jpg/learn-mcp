import type { D1Migration } from "cloudflare:test";

// Only vitest.config.ts sets this value, so the Worker itself never has it.
declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: Array<D1Migration>;
		}
	}
}
