// One rule of a document, and the line that it stands on.
export type Passage = {
	line: number;
	content: string;
};

// Every line is one rule, and becomes one passage. So each rule gets its own place
// on the map of meanings, and an answer can name the exact line. Empty lines are
// left out but still counted, so that the numbers match the document.
export function splitIntoPassages(text: string): Array<Passage> {
	return text
		.split(/\r?\n/)
		.map((content, index) => ({ line: index + 1, content: content.trim() }))
		.filter(({ content }) => content !== "");
}

// What the model reads. The number in front of a rule says nothing about its meaning.
export function meaningOf({ content }: Passage): string {
	return content.replace(/^\d+[.)]\s+/, "");
}
