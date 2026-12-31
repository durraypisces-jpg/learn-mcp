import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { splitIntoPassages } from "../src/passages.ts";
import type { Passage } from "../src/passages.ts";

const FOLDER = path.join(import.meta.dirname, "../policies");

// Which company gets which sample policies, for each file with a connection
// string. All of these companies are made up.
export const COMPANIES: Record<string, Array<{ orgId: string; policies: string }>> = {
	dev: [
		{ orgId: "org_demo", policies: "small-shop" },
		{ orgId: "c753ae92-0708-4ada-b1dd-48599593107e", policies: "retailer" },
	],
	live: [{ orgId: "ccae6e4f-bbfe-4b26-a617-eba27cdc041e", policies: "small-shop" }],
	retailer: [{ orgId: "016978e4-ea70-433c-8396-c661b885de12", policies: "retailer" }],
};

export type PolicyFile = {
	title: string;
	passages: Array<Passage>;
};

// "discount-policy.md" becomes the document "Discount policy".
export async function readPolicies(folder: string): Promise<Array<PolicyFile>> {
	const names = (await readdir(path.join(FOLDER, folder))).filter((name) => name.endsWith(".md"));
	return Promise.all(
		names.toSorted().map(async (name) => {
			const words = path.basename(name, ".md").replaceAll("-", " ");
			return {
				title: words.charAt(0).toUpperCase() + words.slice(1),
				passages: splitIntoPassages(await readFile(path.join(FOLDER, folder, name), "utf8")),
			};
		}),
	);
}
