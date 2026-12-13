-- An account's name is never its address. A stored name that is blank or is
-- the account's address is emptied, so the app asks for a name when the
-- account is next opened. A name typed as the address on purpose cannot be
-- told apart from one stored in its place, and is emptied too. Hand-written.

update "user" set "name" = ''
where "name" is null or trim("name") = '' or lower(trim("name")) = lower(trim("email"));
