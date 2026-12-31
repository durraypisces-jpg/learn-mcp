import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-08.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "2800cb58-f6fd-4c5f-b00e-cfee1f994101" }),
			// Copies of the companies' settings, for fast reading.
			SETTINGS_CACHE: bindings.kv({ id: "f359ac0e6a2f4745b9b5b97eeef2c43d" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Cloudflare's AI models. Ours turns texts into embeddings (src/embed.ts).
			AI: bindings.ai(),
			// "test" is a stand-in that needs no network. It is for the tests only.
			EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
			// The way to Neon, signed in as sales_connector on the branch step-08. Its
			// password is only at Cloudflare. On this computer, cf dev goes straight to
			// step-08-dev instead, with the string that npm run db:password put in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "e93b7c293f11462fad8b0086a624606d" }),
			// The large retailer's own database. No other company's requests go there.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "1ed017a454074227954806b42bab2c3c" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
