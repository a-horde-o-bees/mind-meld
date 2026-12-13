-- The record of every online change made to a collection, written in the same
-- batch as the change. It holds ids and values only: `writer` is a writer id
-- as a document's history records one, `member` an account id and `invite` an
-- invite's id, never a name or an address, which a read looks up as it
-- answers. Neither names an account by reference, so an entry outlives the
-- account. `id` orders entries made in the same millisecond. Hand-written.

create table "online_change" ("id" integer primary key autoincrement, "collectionId" text not null references "collection" ("id") on delete cascade, "at" integer not null, "writer" text not null, "op" text not null, "invite" text, "member" text, "held" text not null default '{}');
create index "online_change_collection_idx" on "online_change" ("collectionId", "id");
