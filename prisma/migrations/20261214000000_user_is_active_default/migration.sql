-- The Prisma model declares @default(false), but the earlier migration added the column without a default.
ALTER TABLE "User" ALTER COLUMN "isActive" SET DEFAULT false;
