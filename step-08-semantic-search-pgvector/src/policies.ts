import type { Embedder } from "./embed.ts";
import { meaningOf, splitIntoPassages } from "./passages.ts";
import type { Passage } from "./passages.ts";
import type { TenantDb } from "./tenant.ts";

// A rule with its embedding, ready to be saved.
export interface EmbeddedPassage extends Passage {
	embedding: Array<number>;
}

export const MAX_POLICY_LENGTH = 20_000;
// The model takes at most 100 texts at once.
export const MAX_RULES = 100;
export const MAX_RULE_LENGTH = 1000;

// Signs that a file was not read correctly: control characters, and the character
// that stands for "this could not be read". Tabs and line ends are fine.
const UNREADABLE = /[^\P{Cc}\t\r\n]|\uFFFD/u;

// Checks a document before anything is saved. It can see that a text is empty,
// broken or too large, but not whether its rules are right: that is the admin's part.
export function readPolicy(
	title: string,
	text: string,
): { passages: Array<Passage> } | { problem: string } {
	if (UNREADABLE.test(title) || UNREADABLE.test(text)) {
		return {
			problem:
				"The document has characters that can't be read, so the file is probably damaged or was not read correctly.",
		};
	}
	const passages = splitIntoPassages(text);
	if (passages.length === 0) {
		return { problem: "The document is empty." };
	}
	if (passages.length > MAX_RULES) {
		return {
			problem: `The document has ${passages.length} rules, and at most ${MAX_RULES} are allowed. Split it into documents with different titles.`,
		};
	}
	for (const { line, content } of passages) {
		if (!/\p{L}/u.test(content)) {
			return { problem: `Line ${line} has no words, so it is not a rule.` };
		}
		if (content.length > MAX_RULE_LENGTH) {
			return {
				problem: `Line ${line} has ${content.length} characters, and a rule may have at most ${MAX_RULE_LENGTH}. Put each rule on its own line.`,
			};
		}
	}
	return { passages };
}

// Asking the model takes time and can fail. So this happens before the database
// is touched, and the old version of a document stays in use until then.
export async function embedPassages(
	embedder: Embedder,
	passages: Array<Passage>,
): Promise<Array<EmbeddedPassage>> {
	const embeddings = await embedder.embed(passages.map(meaningOf));
	return passages.map((passage, index) => {
		const embedding = embeddings[index];
		if (!embedding) {
			throw new Error(`Line ${passage.line} has no embedding`);
		}
		return { ...passage, embedding };
	});
}

// Saves a document and removes its old version. It runs inside one transaction
// (runForTenant), so a search sees the whole old version or the whole new one.
// It returns the number of rules that the old version had, or 0 for a new document.
export async function replaceDocument(
	db: TenantDb,
	title: string,
	passages: Array<EmbeddedPassage>,
	model: string,
): Promise<number> {
	// Two admins can save the same title at the same time. The update locks the
	// row, so the second one waits for the first.
	const [document] = await db.rows(
		`INSERT INTO policy_documents (org_id, title) VALUES ($1, $2)
		ON CONFLICT (org_id, lower(title)) DO UPDATE SET title = excluded.title
		RETURNING document_id AS id`,
		[title],
	);
	const id = Number(document?.["id"]);
	const old = await db.rows(
		"DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2 RETURNING line",
		[id],
	);
	await db.rows(
		`INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
		SELECT $1, $2, line, content, embedding::text::vector, $3
		FROM jsonb_to_recordset($4::jsonb) AS new (line int, content text, embedding jsonb)`,
		[id, model, JSON.stringify(passages)],
	);
	return old.length;
}
