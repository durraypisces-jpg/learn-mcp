import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-05.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-30",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "5173064b-43d1-43b6-9692-af7a27aa629d" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon connection string. It holds a password, so only the name is here.
			DATABASE_URL: bindings.secret(),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
