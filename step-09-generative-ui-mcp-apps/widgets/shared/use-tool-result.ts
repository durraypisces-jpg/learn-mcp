import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import type { z } from "zod";

export type ToolResult<T> = { state: "problem"; text: string } | { state: "ready"; data: T };

// The number grows with every result, so the page can start again with a new one.
type Opened<T> = { state: "waiting" } | (ToolResult<T> & { number: number });

type RawResult = Awaited<ReturnType<App["callServerTool"]>>;

// The same check for the result that opens the page and for the results of tools
// that the page calls later. The schema is the one the server uses.
export function readResult<T>(result: RawResult, schema: z.ZodType<T>): ToolResult<T> {
	if (result.isError) {
		// The server's own text is written for the model, so people get another one.
		return {
			state: "problem",
			text: "The server couldn't do this. Try again in a moment, or ask in the chat.",
		};
	}
	const read = schema.safeParse(result.structuredContent);
	return read.success
		? { state: "ready", data: read.data }
		: { state: "problem", text: "This answer can't be shown here. Ask again in the chat." };
}

// Calls a tool of our server through the chat app.
export async function callTool<T>(
	app: App,
	name: string,
	args: object,
	schema: z.ZodType<T>,
): Promise<ToolResult<T>> {
	try {
		return readResult(await app.callServerTool({ name, arguments: { ...args } }), schema);
	} catch {
		// The app refused the call, or the connection broke.
		return { state: "problem", text: "The server didn't answer. Try again in a moment." };
	}
}

// Tells the model what is on the screen now, without a message in the chat. Not
// every app can do this, and the page works without it.
export function tellModel(app: App, text: string): void {
	if (app.getHostCapabilities()?.updateModelContext) {
		app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
	}
}

// Connects the page to the chat app, follows its theme, and gives the data of
// the tool that opened the page. It uses only the MCP Apps standard.
export function useToolResult<T>(
	name: string,
	schema: z.ZodType<T>,
): { app: App | null; result: Opened<T> } {
	const [result, setResult] = useState<Opened<T>>({ state: "waiting" });
	const { app, error } = useApp({
		appInfo: { name, version: "1.0.0" },
		capabilities: {},
		// Before the connection, so that no result can arrive unheard.
		onAppCreated: (created) => {
			let number = 0;
			const open = (opened: ToolResult<T>) => {
				number += 1;
				setResult({ ...opened, number });
			};
			created.ontoolresult = (raw) => open(readResult(raw, schema));
			created.ontoolcancelled = () => open({ state: "problem", text: "This request was stopped." });
		},
	});
	useHostStyles(app, app?.getHostContext());
	return {
		app,
		result: error
			? { state: "problem", text: "This page couldn't connect to the chat app.", number: 0 }
			: result,
	};
}
