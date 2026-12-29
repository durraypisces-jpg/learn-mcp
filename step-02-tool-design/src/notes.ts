import { z } from "zod";

// One schema gives the TypeScript type and the check on what KV returns.
export const noteSchema = z.object({
	id: z.string(),
	company: z.string(),
	contact: z.string().optional(),
	summary: z.string(),
	followUpDate: z.string().optional(),
	createdAt: z.string(),
});
export type Note = z.infer<typeof noteSchema>;
export type NewNote = Omit<Note, "id" | "createdAt">;

// The short version of a note, for lists. KV keeps it beside the key, so a
// list needs no extra read for each note. KV allows 1,024 bytes for it.
const notePreviewSchema = noteSchema
	.pick({ company: true, contact: true, followUpDate: true, createdAt: true })
	.extend({ preview: z.string() });
export const listedNoteSchema = notePreviewSchema.extend({ id: z.string() });
export type ListedNote = z.infer<typeof listedNoteSchema>;

const PREFIX = "note:";
const PREVIEW_LENGTH = 80;

// KV lists keys from low to high. Counting down from a large number makes the
// newest note's key the lowest, so the newest note comes first.
function newId(now: Date): string {
	const countdown = String(9_999_999_999_999 - now.getTime()).padStart(13, "0");
	return `${countdown}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function createNote(kv: KVNamespace, input: NewNote): Promise<Note> {
	const now = new Date();
	const note: Note = { id: newId(now), ...input, createdAt: now.toISOString() };
	const metadata: z.infer<typeof notePreviewSchema> = {
		company: note.company,
		contact: note.contact,
		followUpDate: note.followUpDate,
		createdAt: note.createdAt,
		preview: note.summary.slice(0, PREVIEW_LENGTH),
	};
	await kv.put(PREFIX + note.id, JSON.stringify(note), { metadata });
	return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
	const stored: unknown = await kv.get(PREFIX + id, "json");
	return stored === null ? null : noteSchema.parse(stored);
}

// Returns false when there is no such note, because KV's own delete says nothing.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
	if ((await kv.get(PREFIX + id)) === null) {
		return false;
	}
	await kv.delete(PREFIX + id);
	return true;
}

export async function listNotes(
	kv: KVNamespace,
	{ company, limit }: { company?: string | undefined; limit: number },
): Promise<{ notes: Array<ListedNote>; hasMore: boolean }> {
	const wanted = company?.toLowerCase();
	const notes: Array<ListedNote> = [];
	let cursor: string | undefined;
	do {
		// Each page needs the cursor of the page before it, so they can't run at once.
		const page = await kv.list({ prefix: PREFIX, cursor });
		for (const key of page.keys) {
			const preview = notePreviewSchema.parse(key.metadata);
			if (wanted && !preview.company.toLowerCase().includes(wanted)) {
				continue;
			}
			if (notes.length === limit) {
				return { notes, hasMore: true };
			}
			notes.push({ id: key.name.slice(PREFIX.length), ...preview });
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return { notes, hasMore: false };
}
