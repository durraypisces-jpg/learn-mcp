import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { z } from "zod";
import { MODEL, workersAi } from "../src/embed.ts";
import type { Embedder } from "../src/embed.ts";

const FILE = ".env.workers-ai";

// The scripts run on this computer, where the Worker's AI binding doesn't exist.
// So they ask Workers AI over the web, with a token from a file that Git ignores.
// Its name isn't CLOUDFLARE_API_TOKEN, because cf would use that one for deploys.
export async function workersAiFromHere(): Promise<Embedder> {
	const settings = z
		.object({
			WORKERS_AI_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/),
			WORKERS_AI_API_TOKEN: z.string().regex(/^[\w-]{30,}$/),
		})
		.safeParse(parseEnv(await readFile(FILE, "utf8").catch(() => "")));
	if (!settings.success || settings.data.WORKERS_AI_API_TOKEN.startsWith("replace-me")) {
		throw new Error(`Put your Workers AI token in ${FILE}. .env.example says how.`);
	}
	const { WORKERS_AI_ACCOUNT_ID: account, WORKERS_AI_API_TOKEN: token } = settings.data;
	return workersAi(async (input) => {
		const response = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify(input),
			},
		);
		if (!response.ok) {
			throw new Error(`Workers AI answered ${response.status}. Check the token in ${FILE}.`);
		}
		return z.object({ result: z.looseObject({}) }).parse(await response.json()).result;
	});
}
