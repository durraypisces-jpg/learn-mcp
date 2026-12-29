import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. It is safe to share because it holds
// no request data: it calls createServer again for every request.
// notify reaches only the apps that hold a subscriptions/listen stream open on
// this same handler. An app without one sees the change at its next list request.
const handler = createMcpHandler(() => createServer(() => handler.notify.resourcesChanged()), {
	route: "/mcp",
});

export default {
	fetch(request, env, ctx) {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
