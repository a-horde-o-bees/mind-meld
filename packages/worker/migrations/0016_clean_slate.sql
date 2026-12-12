-- Every document and every collection's list is dropped with the Durable
-- Object class that held them (migration v2 in `wrangler.jsonc`), so the rows
-- that registered a document's room against its collection and counted its
-- bytes point at nothing. Accounts, collections, their members and
-- invites, and every setting stay. Hand-written.

delete from "document";
