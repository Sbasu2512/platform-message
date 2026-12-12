/*
  Warnings:

  - You are about to alter the column `username` on the `User` table. The data in that column could be lost. The data in that column will be cast from `VarChar(32)` to `VarChar(30)`.
  - Added the required column `displayName` to the `User` table without a default value. This is not possible if the table is not empty.
  - Changed the type of `createdAt` on the `User` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.
  - Changed the type of `updatedAt` on the `User` table. No cast exists, the column would be dropped and recreated, which cannot be done if there is data, since the column is required.

*/
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "displayName" VARCHAR(50) NOT NULL,
ALTER COLUMN "username" SET DATA TYPE VARCHAR(30),
DROP COLUMN "createdAt",
ADD COLUMN     "createdAt" BIGINT NOT NULL,
DROP COLUMN "updatedAt",
ADD COLUMN     "updatedAt" BIGINT NOT NULL;
