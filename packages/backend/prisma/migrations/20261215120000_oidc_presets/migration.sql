-- The generic "Single sign-on (OIDC)" provider is replaced by branded Pocket ID and Authentik
-- providers sharing the same flow. Carry any existing generic configuration and linked
-- identities over to Pocket ID so an install that had configured Pocket ID keeps its client
-- details and enabled state without re-entering them.
DELETE FROM "AuthProviderSettings"
WHERE "provider" = 'oidc'
  AND EXISTS (SELECT 1 FROM "AuthProviderSettings" p WHERE p."provider" = 'pocketid');
UPDATE "AuthProviderSettings" SET "provider" = 'pocketid' WHERE "provider" = 'oidc';

DELETE FROM "UserProvider"
WHERE "provider" = 'oidc'
  AND EXISTS (
    SELECT 1 FROM "UserProvider" p
    WHERE p."userId" = "UserProvider"."userId" AND p."provider" = 'pocketid'
  );
UPDATE "UserProvider" SET "provider" = 'pocketid' WHERE "provider" = 'oidc';
