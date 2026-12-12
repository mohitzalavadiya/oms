-- CreateEnum
CREATE TYPE "SecurityIncidentSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "SecurityIncidentStatus" AS ENUM (
  'DETECTED',
  'CONTAINED',
  'INVESTIGATING',
  'REMEDIATED',
  'CLOSED'
);

-- AlterTable
ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SecurityIncident" (
  "id" TEXT NOT NULL,
  "incidentCode" TEXT NOT NULL,
  "severity" "SecurityIncidentSeverity" NOT NULL,
  "status" "SecurityIncidentStatus" NOT NULL DEFAULT 'DETECTED',
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "detectedAt" TIMESTAMP(3) NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "ownerId" TEXT NOT NULL,
  "involvesAmazonInformation" BOOLEAN NOT NULL DEFAULT false,
  "amazonNotifyDeadlineAt" TIMESTAMP(3),
  "amazonNotifiedAt" TIMESTAMP(3),
  "amazonNotifyRecipient" TEXT,
  "amazonNotifySender" TEXT,
  "amazonNotifyMethod" TEXT,
  "amazonNotifyEvidenceRef" TEXT,
  "containmentNotes" TEXT,
  "remediationNotes" TEXT,
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "SecurityIncident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SecurityIncident_incidentCode_key" ON "SecurityIncident"("incidentCode");

-- CreateIndex
CREATE INDEX "SecurityIncident_status_involvesAmazonInformation_amazonNotifyDeadlineAt_idx"
  ON "SecurityIncident"("status", "involvesAmazonInformation", "amazonNotifyDeadlineAt");
