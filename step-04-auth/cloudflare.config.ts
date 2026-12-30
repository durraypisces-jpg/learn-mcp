import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-04.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "6087d7f2-83d6-4a65-9f92-590f24661edf" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			NOTES: bindings.kv({ id: "9f716b4e25c643619ba21a5ce00aabae" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
