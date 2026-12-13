-- The whole D1 schema. Every statement creates only what is missing, so the
-- file applies, changing nothing, to a database that already holds it.
-- better-auth's tables are as the installed better-auth expects them
-- (`scripts/generate-schema.mjs` writes what an upgrade adds).

create table if not exists "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null);

create table if not exists "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);
create index if not exists "session_userId_idx" on "session" ("userId");

create table if not exists "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);
create index if not exists "account_userId_idx" on "account" ("userId");

create table if not exists "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);
create index if not exists "verification_identifier_idx" on "verification" ("identifier");

create table if not exists "rate_limit" ("key" text not null primary key, "count" integer not null, "resetAt" integer not null);
create index if not exists "rate_limit_resetAt_idx" on "rate_limit" ("resetAt");

create table if not exists "jwks" ("id" text not null primary key, "publicKey" text not null, "privateKey" text not null, "createdAt" date not null, "expiresAt" date, "alg" text, "crv" text);

create table if not exists "oauthClient" ("id" text not null primary key, "clientId" text not null unique, "clientSecret" text, "clientDiscoveryId" text, "disabled" integer, "skipConsent" integer, "enableEndSession" integer, "subjectType" text, "scopes" text, "clientCredentialsScopes" text, "userId" text references "user" ("id") on delete cascade, "createdAt" date, "updatedAt" date, "name" text, "uri" text, "icon" text, "contacts" text, "tos" text, "policy" text, "softwareId" text, "softwareVersion" text, "softwareStatement" text, "redirectUris" text not null, "postLogoutRedirectUris" text, "backchannelLogoutUri" text, "backchannelLogoutSessionRequired" integer, "tokenEndpointAuthMethod" text, "applicationType" text, "jwks" text, "jwksUri" text, "grantTypes" text, "responseTypes" text, "requirePKCE" integer, "dpopBoundAccessTokens" integer, "referenceId" text, "metadata" text);
create index if not exists "oauthClient_userId_idx" on "oauthClient" ("userId");

create table if not exists "oauthResource" ("id" text not null primary key, "identifier" text not null unique, "name" text not null, "accessTokenTtl" integer, "refreshTokenTtl" integer, "signingAlgorithm" text, "signingKeyId" text, "allowedScopes" text, "customClaims" text, "dpopBoundAccessTokensRequired" integer, "disabled" integer, "createdAt" date, "updatedAt" date, "policyVersion" integer, "metadata" text);

create table if not exists "oauthClientResource" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "resourceId" text not null references "oauthResource" ("identifier") on delete cascade, "metadata" text, "createdAt" date);
create index if not exists "oauthClientResource_clientId_idx" on "oauthClientResource" ("clientId");
create index if not exists "oauthClientResource_resourceId_idx" on "oauthClientResource" ("resourceId");
create unique index if not exists "oauthClientResource_clientId_resourceId_uidx" on "oauthClientResource" ("clientId", "resourceId");

create table if not exists "oauthRefreshToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text not null references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "rotatedAt" date, "rotationReplayResponse" text, "rotationReplayExpiresAt" date, "authTime" date, "confirmation" text, "scopes" text not null);
create index if not exists "oauthRefreshToken_clientId_idx" on "oauthRefreshToken" ("clientId");
create index if not exists "oauthRefreshToken_sessionId_idx" on "oauthRefreshToken" ("sessionId");
create index if not exists "oauthRefreshToken_userId_idx" on "oauthRefreshToken" ("userId");
create index if not exists "oauthRefreshToken_authorizationCodeId_idx" on "oauthRefreshToken" ("authorizationCodeId");

create table if not exists "oauthAccessToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "refreshId" text references "oauthRefreshToken" ("id") on delete cascade, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "confirmation" text, "scopes" text not null);
create index if not exists "oauthAccessToken_clientId_idx" on "oauthAccessToken" ("clientId");
create index if not exists "oauthAccessToken_sessionId_idx" on "oauthAccessToken" ("sessionId");
create index if not exists "oauthAccessToken_userId_idx" on "oauthAccessToken" ("userId");
create index if not exists "oauthAccessToken_authorizationCodeId_idx" on "oauthAccessToken" ("authorizationCodeId");
create index if not exists "oauthAccessToken_refreshId_idx" on "oauthAccessToken" ("refreshId");

create table if not exists "oauthConsent" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "resources" text, "requestedUserInfoClaims" text, "scopes" text not null, "createdAt" date not null, "updatedAt" date not null);
create index if not exists "oauthConsent_clientId_idx" on "oauthConsent" ("clientId");
create index if not exists "oauthConsent_userId_idx" on "oauthConsent" ("userId");

create table if not exists "oauthClientAssertion" ("id" text not null primary key, "expiresAt" date not null);

create table if not exists "appearance" ("userId" text not null primary key references "user" ("id") on delete cascade, "diffMark" text not null, "palette" text not null default 'standard');

create table if not exists "history_default" ("userId" text not null primary key references "user" ("id") on delete cascade, "days" integer not null);

create table if not exists "collection" ("id" text not null primary key, "name" text not null, "personalOf" text unique references "user" ("id") on delete cascade, "createdAt" integer not null, "historyDays" integer not null);

create table if not exists "document" ("room" text not null primary key, "collectionId" text not null references "collection" ("id") on delete cascade, "createdBy" text references "user" ("id") on delete set null, "bytes" integer not null default 0);
create index if not exists "document_collectionId_idx" on "document" ("collectionId");
create index if not exists "document_createdBy_idx" on "document" ("createdBy");

-- "order" is null until the member first places the collection in their sidebar.
create table if not exists "collection_member" ("collectionId" text not null references "collection" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null check ("role" in ('editor', 'reader')), "order" text, primary key ("collectionId", "userId"));
create index if not exists "collection_member_userId_idx" on "collection_member" ("userId");

create table if not exists "collection_invite" ("id" text not null unique, "collectionId" text not null references "collection" ("id") on delete cascade, "email" text not null, "role" text not null check ("role" in ('editor', 'reader')), "createdAt" integer not null, primary key ("collectionId", "email"));
create index if not exists "collection_invite_email_idx" on "collection_invite" ("email");

create table if not exists "collection_inviter" ("collectionId" text not null, "email" text not null, "userId" text not null references "user" ("id") on delete cascade, "invitedAt" integer not null, primary key ("collectionId", "email", "userId"), foreign key ("collectionId", "email") references "collection_invite" ("collectionId", "email") on delete cascade);
create index if not exists "collection_inviter_userId_idx" on "collection_inviter" ("userId");

-- Ids and values only: "writer", "member" and "invite" name no row by reference,
-- so an entry outlives the account it names. "id" orders entries made in the
-- same millisecond.
create table if not exists "online_change" ("id" integer primary key autoincrement, "collectionId" text not null references "collection" ("id") on delete cascade, "at" integer not null, "writer" text not null, "op" text not null, "invite" text, "member" text, "held" text not null default '{}');
create index if not exists "online_change_collection_idx" on "online_change" ("collectionId", "id");
