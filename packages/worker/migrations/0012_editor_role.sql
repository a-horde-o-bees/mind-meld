-- A member of a collection is an editor or a reader; an owner becomes an
-- editor. Both tables are rebuilt because SQLite cannot change a check
-- constraint in place. Nothing references either table, so dropping them
-- cascades nowhere. Hand-written.

create table "collection_member_new" ("collectionId" text not null references "collection" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null check ("role" in ('editor', 'reader')), "order" text, primary key ("collectionId", "userId"));
insert into "collection_member_new" ("collectionId", "userId", "role", "order")
  select "collectionId", "userId", case "role" when 'owner' then 'editor' else "role" end, "order" from "collection_member";
drop table "collection_member";
alter table "collection_member_new" rename to "collection_member";
create index "collection_member_userId_idx" on "collection_member" ("userId");

create table "collection_invite_new" ("collectionId" text not null references "collection" ("id") on delete cascade, "email" text not null, "role" text not null check ("role" in ('editor', 'reader')), "createdAt" integer not null, primary key ("collectionId", "email"));
insert into "collection_invite_new" ("collectionId", "email", "role", "createdAt")
  select "collectionId", "email", case "role" when 'owner' then 'editor' else "role" end, "createdAt" from "collection_invite";
drop table "collection_invite";
alter table "collection_invite_new" rename to "collection_invite";
create index "collection_invite_email_idx" on "collection_invite" ("email");
