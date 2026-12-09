-- Region + quota settings.
ALTER TABLE "AppSettings" ADD COLUMN "releaseRegion" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "requestQuotaPerDay" INTEGER NOT NULL DEFAULT 0;

-- "Notify me" follows.
CREATE TABLE "MediaFollow" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "mediaId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "MediaFollow_userId_mediaId_key" ON "MediaFollow"("userId", "mediaId");
CREATE INDEX "MediaFollow_mediaId_idx" ON "MediaFollow"("mediaId");

-- Deletion trail.
CREATE TABLE "DeletionAudit" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "actorId" INTEGER,
    "actorName" TEXT,
    "title" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "DeletionAudit_createdAt_idx" ON "DeletionAudit"("createdAt");
