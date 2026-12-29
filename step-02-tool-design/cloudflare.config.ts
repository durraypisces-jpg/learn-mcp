import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "b98dd6d6cfef4a2b9ad1a8ad97c1adad" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
});
