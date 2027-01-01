import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-09.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-09",
		// The newest date that the installed Workers runtime knows.
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "c8b4e7b6-e7b8-4a9e-9335-15c8568fd8da" }),
			// Copies of the companies' settings, for fast reading.
			SETTINGS_CACHE: bindings.kv({ id: "4ed9b10ca7be4880ae1ca2d5f88c007c" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Cloudflare's AI models. Ours turns texts into embeddings (src/embed.ts).
			AI: bindings.ai(),
			// "test" is a stand-in that needs no network. It is for the tests only.
			EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
			// The way to Neon, signed in as sales_connector on the branch step-09. Its
			// password is only at Cloudflare. On this computer, cf dev goes straight to
			// step-08-dev instead, with the string that npm run db:password put in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "bfc3b1aada544cbb97a91fb7f1bf71ed" }),
			// The large retailer's own database. No other company's requests go there.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "35279da8ed5348e6b8242a9b23ed1c1e" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
