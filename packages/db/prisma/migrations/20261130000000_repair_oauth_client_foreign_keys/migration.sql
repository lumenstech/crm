-- The original MCP OAuth migration created oauthApplication, then the
-- Better Auth OAuth provider standardized on oauthClient. The later schema
-- reconciliation left the old constraints in place because they reused the
-- same constraint names. Repoint the live token/consent relations to the
-- canonical Better Auth table without changing any rows or grants.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "oauthConsent"
DROP CONSTRAINT IF EXISTS "oauthConsent_clientId_fkey";

ALTER TABLE "oauthConsent"
ADD CONSTRAINT "oauthConsent_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "oauthAccessToken"
DROP CONSTRAINT IF EXISTS "oauthAccessToken_clientId_fkey";

ALTER TABLE "oauthAccessToken"
ADD CONSTRAINT "oauthAccessToken_clientId_fkey"
FOREIGN KEY ("clientId") REFERENCES "oauthClient"("clientId")
ON DELETE CASCADE ON UPDATE CASCADE;
