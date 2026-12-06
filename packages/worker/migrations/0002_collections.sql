-- Collections, their members and the documents they hold. Hand-written, unlike
-- 0001_auth.sql: better-auth does not know about these tables.

create table "collection" ("id" text not null primary key, "name" text not null, "personalOf" text unique references "user" ("id") on delete cascade, "createdAt" integer not null);

create table "collection_member" ("collectionId" text not null references "collection" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null check ("role" in ('owner', 'editor', 'reader')), primary key ("collectionId", "userId"));

create index "collection_member_userId_idx" on "collection_member" ("userId");

create table "document" ("room" text not null primary key, "collectionId" text not null references "collection" ("id") on delete cascade);

create index "document_collectionId_idx" on "document" ("collectionId");
