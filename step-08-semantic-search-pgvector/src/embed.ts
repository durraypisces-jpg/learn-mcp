import { z } from "zod";
import { embedForTests, TEST_MODEL, TEST_THRESHOLD } from "./embed-for-tests.ts";

// Turns texts into embeddings: lists of numbers that are close together when the
// texts mean nearly the same. Only numbers of the same model can be compared, so
// every embedding travels with the name of its model.
export interface Embedder {
	model: string;
	// The lowest similarity that counts as an answer. It belongs to the model, because
	// every model has its own map: 0.54 can mean "related" for one and "unrelated" for another.
	threshold: number;
	embed: (texts: Array<string>) => Promise<Array<Array<number>>>;
}

export const MODEL = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024;

// The learner's choice, from our first questions: right answers scored 0.64 and
// more, and questions that the policies don't cover 0.54 and less.
export const THRESHOLD = 0.6;

// Any answer that is not exactly this stops the work. A wrong embedding that gets
// into the table would give wrong answers later, and nobody would see why.
const answerSchema = z.object({
	data: z.array(z.array(z.number()).length(DIMENSIONS)),
});

// "ask" is the way to the model: the AI binding in the Worker, or the web address
// of Workers AI in the scripts on our computer.
export function workersAi(
	ask: (input: { text: Array<string> }) => Promise<object | undefined>,
): Embedder {
	return {
		model: MODEL,
		threshold: THRESHOLD,
		embed: async (texts) => {
			if (texts.length === 0) {
				return [];
			}
			const answer = answerSchema.safeParse(await ask({ text: texts }));
			if (!answer.success || answer.data.data.length !== texts.length) {
				throw new Error(`${MODEL} didn't give ${DIMENSIONS} numbers for each text`);
			}
			return answer.data.data;
		},
	};
}

// The setting EMBEDDER decides, and only the tests set it to "test".
export function embedderOf({ AI, EMBEDDER }: Pick<Env, "AI" | "EMBEDDER">): Embedder {
	return EMBEDDER === "test"
		? {
				model: TEST_MODEL,
				threshold: TEST_THRESHOLD,
				embed: async (texts) => texts.map(embedForTests),
			}
		: workersAi(async (input) => AI.run(MODEL, input));
}
