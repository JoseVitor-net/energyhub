-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('admin', 'editor', 'viewer');

-- AlterTable
ALTER TABLE "users" ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'viewer';

-- Bootstrap: the oldest account becomes the first administrator.
UPDATE "users"
SET "role" = 'admin'
WHERE "id" = (
  SELECT "id" FROM "users" ORDER BY "createdAt" ASC LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM "users" WHERE "role" = 'admin');
