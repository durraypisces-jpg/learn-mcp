-- The tool add_policy_document saves a policy, or replaces its old version. So the
-- server's login gets the rights for exactly that, and no right to delete a document.
GRANT INSERT, UPDATE ON policy_documents TO sales_connector;
GRANT INSERT, DELETE ON policy_passages TO sales_connector;

-- "Returns Policy" and "returns policy" are the same document. As two documents
-- they could hold two different rules, and the search would find both.
CREATE UNIQUE INDEX policy_documents_one_title ON policy_documents (org_id, lower(title));
ALTER TABLE policy_documents DROP CONSTRAINT policy_documents_org_id_title_key;
