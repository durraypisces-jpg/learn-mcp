// The text is for people and for apps that show only text. The structured
// content is the same answer as data, for the model and for later widgets.
export function answer<T extends object>(text: string, structuredContent: T) {
	return { content: [{ type: "text" as const, text }], structuredContent };
}

export function failure(text: string) {
	return { content: [{ type: "text" as const, text }], isError: true };
}

export const UNAVAILABLE =
	"The sales database didn't answer. Try once more. If it fails again, tell the user that sales data is not available right now, and don't guess the numbers.";

// Hints about side effects. Apps use them to decide when to ask the user first.
// openWorldHint is false because the tools touch only our own databases.
export const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// Hiding a tool would not protect it, so each admin tool checks the role in the call.
export function adminsOnly(action: string) {
	return failure(
		`403 Forbidden: only an admin of this company can ${action}. Tell the user to ask their company's admin. Trying again won't help.`,
	);
}
