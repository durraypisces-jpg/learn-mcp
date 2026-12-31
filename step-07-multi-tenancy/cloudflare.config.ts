import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-07.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "4c7599b4-8890-4a6e-84d3-ced783466832" }),
			// Copies of the companies' settings, for fast reading.
			SETTINGS_CACHE: bindings.kv({ id: "1c6f724e4fd140a6b962e2f03196dad4" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			// The way to Neon, signed in as sales_connector on the branch step-07. Its
			// password is only at Cloudflare. On this computer, cf dev goes straight to
			// step-07-dev instead, with the string that npm run db:password put in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "309a04b84106461d8f0dba8d196eb02b" }),
			// The large retailer's own database. No other company's requests go there.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "024551c3fb114bb09048b1f29eada4bd" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
