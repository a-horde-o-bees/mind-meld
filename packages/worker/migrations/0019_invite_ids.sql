-- Every invite has an id of its own, so a member who did not type its address
-- can withdraw it or change its role without being shown the address. SQLite
-- cannot add a column that is not null and unique in place, so the table is
-- rebuilt as in 0015, the inviters copied aside first and put back after.
-- Hand-written.

create table "keep_collection_inviter" as select * from "collection_inviter";

create table "collection_invite_new" ("id" text not null unique, "collectionId" text not null references "collection" ("id") on delete cascade, "email" text not null, "role" text not null check ("role" in ('editor', 'reader')), "createdAt" integer not null, primary key ("collectionId", "email"));
insert into "collection_invite_new" ("id", "collectionId", "email", "role", "createdAt")
  select lower(hex(randomblob(16))), "collectionId", "email", "role", "createdAt" from "collection_invite";
drop table "collection_invite";
alter table "collection_invite_new" rename to "collection_invite";
create index "collection_invite_email_idx" on "collection_invite" ("email");

insert into "collection_inviter" ("collectionId", "email", "userId", "invitedAt")
  select "collectionId", "email", "userId", "invitedAt" from "keep_collection_inviter";

drop table "keep_collection_inviter";
