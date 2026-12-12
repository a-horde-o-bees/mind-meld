-- Every invitation waits for its person to join or decline, whether or not
-- their address has an account. Who invited them is kept per invitation, one
-- row for each editor who did, and goes with the invitation or with that
-- editor's account. Invitations made before this have no inviter. Nothing
-- counts the collections an account created any more, so the index for that
-- goes. Hand-written.

create table "collection_inviter" ("collectionId" text not null, "email" text not null, "userId" text not null references "user" ("id") on delete cascade, "invitedAt" integer not null, primary key ("collectionId", "email", "userId"), foreign key ("collectionId", "email") references "collection_invite" ("collectionId", "email") on delete cascade);

create index "collection_inviter_userId_idx" on "collection_inviter" ("userId");

drop index "collection_createdBy_idx";
