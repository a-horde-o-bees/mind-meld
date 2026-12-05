-- Invitations for addresses that have no account yet. Hand-written.

create table "collection_invite" ("collectionId" text not null references "collection" ("id") on delete cascade, "email" text not null, "role" text not null check ("role" in ('owner', 'editor', 'reader')), "createdAt" integer not null, primary key ("collectionId", "email"));

create index "collection_invite_email_idx" on "collection_invite" ("email");
