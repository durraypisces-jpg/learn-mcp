-- A map of near neighbours (HNSW), so that a search needn't compare the question
-- with every rule. With few rules, Postgres reads them all and doesn't use it:
-- that is as fast, and exact. "cosine" must fit the <=> in our searches.
CREATE INDEX policy_passages_embedding ON policy_passages USING hnsw (embedding vector_cosine_ops);
