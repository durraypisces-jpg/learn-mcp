// Stands in for the real model in the tests: no network, no cost, and always the
// same numbers. It knows only words and a few words that mean the same, so it can
// show that our search works, but not how good the real model is. Some words are here
// because our fixed questions use them, so its score is no proof of quality.
export const TEST_MODEL = "test-words-v1";
export const TEST_THRESHOLD = 0.3;

const DIMENSIONS = 1024;

// Words that say nothing about the topic.
const IGNORED = new Set(
	"a allowed already an and any are as at be been but by can could did do does for from get gets give had has have how i if in is it its may me more most must my no not of on only or our say should so than that the their them then there they this to up us want was we what when which who will with within without would you your".split(
		" ",
	),
);

// The first word of each line stands for all the others.
const SAME = new Map(
	[
		"new first first-time never",
		"discount reduction cheaper off coupon",
		"customer buyer client shopper",
		"return returned back",
		"damaged broken faulty fault crushed",
		"refund money reimbursed",
		"pay paid pays payment",
		"product item goods",
		"delivery arrived delivered shipped",
		"hot warm",
		"drink beverage",
		"clothes shirts laundry",
		"opened open",
		"unpaid owe",
		"together total",
		"approve yes",
		"reported tell",
		"late deadline",
	].flatMap((line) => {
		const [word = "", ...others] = line.split(" ");
		return others.map((other): [string, string] => [other, word]);
	}),
);

function wordsOf(text: string): Array<string> {
	return (text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])
		.filter((word) => !IGNORED.has(word))
		.map((word) => SAME.get(word) ?? word)
		.map((word) => (word.length > 3 ? word.replace(/s$/, "") : word))
		.map((word) => SAME.get(word) ?? word);
}

// Always the same place for the same word (the FNV-1a hash).
function placeOf(word: string): number {
	let hash = 0x81_1c_9d_c5;
	for (const letter of word) {
		hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 0x01_00_01_93) >>> 0;
	}
	return hash % DIMENSIONS;
}

export function embedForTests(text: string): Array<number> {
	const numbers = Array.from({ length: DIMENSIONS }, () => 0);
	const words = wordsOf(text);
	// Without any word the list would be all zeros, and that has no direction to compare.
	for (const word of words.length > 0 ? words : [text]) {
		numbers[placeOf(word)] = 1;
	}
	return numbers;
}
