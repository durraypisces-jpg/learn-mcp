import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "8d8c4ee7f618477e976dbf458887fe10" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
});
