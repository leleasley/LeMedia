-- Backfill cooldown + provenance for digital release dates.
ALTER TABLE "Media" ADD COLUMN "digitalReleaseCheckedAt" DATETIME;
ALTER TABLE "Media" ADD COLUMN "digitalReleaseKind" TEXT;
ALTER TABLE "Media" ADD COLUMN "digitalReleaseRegion" TEXT;
