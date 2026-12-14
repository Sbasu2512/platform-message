-- CreateEnum
CREATE TYPE "DeviceKind" AS ENUM ('PHONE', 'DESKTOP');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "isVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "registrationTokenExpiresAt" BIGINT,
ADD COLUMN     "registrationTokenHash" VARCHAR(64),
ADD COLUMN     "verifiedAt" BIGINT;

-- CreateTable
CREATE TABLE "Device" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "DeviceKind" NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "signPub" VARCHAR(44) NOT NULL,
    "boxPub" VARCHAR(44) NOT NULL,
    "prekeyId" VARCHAR(32) NOT NULL,
    "prekeyPub" VARCHAR(44) NOT NULL,
    "bundleSig" VARCHAR(88) NOT NULL,
    "phoneId" VARCHAR(44) NOT NULL,
    "linkedPhoneId" UUID,
    "createdAt" BIGINT NOT NULL,
    "lastSeenAt" BIGINT,
    "revokedAt" BIGINT,

    CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Device_signPub_key" ON "Device"("signPub");

-- CreateIndex
CREATE INDEX "Device_userId_idx" ON "Device"("userId");

-- CreateIndex
CREATE INDEX "Device_linkedPhoneId_idx" ON "Device"("linkedPhoneId");

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_linkedPhoneId_fkey" FOREIGN KEY ("linkedPhoneId") REFERENCES "Device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written (Prisma cannot express partial indexes): a user has at most one active phone,
-- even if two registrations arrive at the same moment.
CREATE UNIQUE INDEX "Device_one_active_phone_per_user" ON "Device"("userId") WHERE "kind" = 'PHONE' AND "revokedAt" IS NULL;
