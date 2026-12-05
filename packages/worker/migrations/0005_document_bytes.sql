-- The saved size of each document, reported by its room, so an account's
-- storage can be summed. Hand-written.

alter table "document" add column "bytes" integer not null default 0;
