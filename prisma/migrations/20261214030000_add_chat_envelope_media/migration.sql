-- CreateTable
CREATE TABLE "Envelope" (
    "id" UUID NOT NULL,
    "clientId" VARCHAR(64) NOT NULL,
    "senderDeviceId" UUID NOT NULL,
    "recipientDeviceId" UUID NOT NULL,
    "envelope" TEXT NOT NULL,
    "mediaIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "createdAt" BIGINT NOT NULL,
    "expiresAt" BIGINT NOT NULL,

    CONSTRAINT "Envelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Media" (
    "id" UUID NOT NULL,
    "ownerDeviceId" UUID NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "createdAt" BIGINT NOT NULL,
    "expiresAt" BIGINT NOT NULL,
    "referenced" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Envelope_recipientDeviceId_createdAt_idx" ON "Envelope"("recipientDeviceId", "createdAt");

-- CreateIndex
CREATE INDEX "Envelope_expiresAt_idx" ON "Envelope"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Envelope_senderDeviceId_clientId_recipientDeviceId_key" ON "Envelope"("senderDeviceId", "clientId", "recipientDeviceId");

-- CreateIndex
CREATE INDEX "Media_expiresAt_idx" ON "Media"("expiresAt");

-- AddForeignKey
ALTER TABLE "Envelope" ADD CONSTRAINT "Envelope_senderDeviceId_fkey" FOREIGN KEY ("senderDeviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Envelope" ADD CONSTRAINT "Envelope_recipientDeviceId_fkey" FOREIGN KEY ("recipientDeviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Media" ADD CONSTRAINT "Media_ownerDeviceId_fkey" FOREIGN KEY ("ownerDeviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
