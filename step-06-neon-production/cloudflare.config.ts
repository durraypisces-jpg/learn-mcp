import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Better Auth must know its own address. Tokens are valid for this address only.
const LIVE = "https://learn-mcp-step-06.stockroom-connect.workers.dev";
const LOCAL = "http://localhost:5173";
const IN_TESTS = "https://example.com";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-30",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: "c7cbe9f4-d76f-424c-9c39-e24b8dcef688" }),
			BETTER_AUTH_URL: bindings.text(
				mode === "development" ? LOCAL : mode === "test" ? IN_TESTS : LIVE,
			),
			BETTER_AUTH_SECRET: bindings.secret(),
			// The way to Neon, signed in as sales_connector on the branch step-06. Its
			// password is only at Cloudflare. On this computer, cf dev goes straight to
			// step-06-dev instead, with the string that npm run db:password put in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "03a5f905015a431595412328ef13dc91" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));
