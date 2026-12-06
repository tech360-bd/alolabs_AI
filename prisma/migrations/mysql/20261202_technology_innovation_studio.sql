-- Technology Innovation Studio
-- Date: 2026-12-02
-- Additive only. Paired rollback: 20261202_technology_innovation_studio_rollback.sql
-- Source of truth for the columns: model TechnologyStudio* in
-- prisma/schema.prisma / prisma/schema.mysql.prisma.
--
-- No existing table is altered. No data is backfilled. No production
-- migration runs automatically: this file is reviewed and applied only by an
-- operator with a separately approved database plan.

CREATE TABLE IF NOT EXISTS `TechnologyStudioProject` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NULL,
  `name` VARCHAR(191) NOT NULL,
  `slug` VARCHAR(191) NOT NULL,
  `mode` VARCHAR(191) NOT NULL DEFAULT 'original',
  `objective` LONGTEXT NOT NULL,
  `referenceUrl` LONGTEXT NULL,
  `referenceNotes` LONGTEXT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
  `currentPhase` VARCHAR(191) NOT NULL DEFAULT 'intake',
  `repositoryUrl` LONGTEXT NULL,
  `defaultBranch` VARCHAR(191) NOT NULL DEFAULT 'main',
  `latestCommitSha` VARCHAR(191) NULL,
  `releaseStatus` VARCHAR(191) NOT NULL DEFAULT 'not_started',
  `createdByUserId` VARCHAR(191) NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `TechnologyStudioProject_companyId_slug_key` (`companyId`, `slug`),
  INDEX `TechnologyStudioProject_companyId_status_idx` (`companyId`, `status`),
  INDEX `TechnologyStudioProject_companyId_updatedAt_idx` (`companyId`, `updatedAt`),
  INDEX `TechnologyStudioProject_projectId_idx` (`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioAgentAssignment` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `agentId` VARCHAR(191) NOT NULL,
  `role` VARCHAR(191) NOT NULL DEFAULT 'engineer',
  `status` VARCHAR(191) NOT NULL DEFAULT 'configured',
  `selectionReason` LONGTEXT NULL,
  `assignedByUserId` VARCHAR(191) NOT NULL,
  `lastEvidenceAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `TechnologyStudioAgentAssignment_projectId_agentId_role_key` (`projectId`, `agentId`, `role`),
  INDEX `TechnologyStudioAgentAssignment_companyId_projectId_idx` (`companyId`, `projectId`),
  INDEX `TechnologyStudioAgentAssignment_agentId_idx` (`agentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioConversation` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `agentId` VARCHAR(191) NULL,
  `title` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'active',
  `createdByUserId` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioConversation_companyId_projectId_updatedAt_idx` (`companyId`, `projectId`, `updatedAt`),
  INDEX `TechnologyStudioConversation_agentId_idx` (`agentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioMessage` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `conversationId` VARCHAR(191) NOT NULL,
  `role` VARCHAR(191) NOT NULL,
  `authorUserId` VARCHAR(191) NULL,
  `agentId` VARCHAR(191) NULL,
  `content` LONGTEXT NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioMessage_companyId_conversationId_createdAt_idx` (`companyId`, `conversationId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioTask` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `assignmentId` VARCHAR(191) NULL,
  `phase` VARCHAR(191) NOT NULL DEFAULT 'planning',
  `title` VARCHAR(191) NOT NULL,
  `description` LONGTEXT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
  `progress` INTEGER NOT NULL DEFAULT 0,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `blockedReason` LONGTEXT NULL,
  `evidenceJson` LONGTEXT NOT NULL,
  `completedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioTask_companyId_projectId_sortOrder_idx` (`companyId`, `projectId`, `sortOrder`),
  INDEX `TechnologyStudioTask_projectId_status_idx` (`projectId`, `status`),
  INDEX `TechnologyStudioTask_assignmentId_idx` (`assignmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioWorkspace` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `agentSessionId` VARCHAR(191) NULL,
  `path` VARCHAR(191) NOT NULL,
  `branchName` VARCHAR(191) NOT NULL,
  `baseCommitSha` VARCHAR(191) NULL,
  `headCommitSha` VARCHAR(191) NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'provisioning',
  `sandboxMode` VARCHAR(191) NOT NULL DEFAULT 'temporary_directory',
  `resourceLimitsJson` LONGTEXT NOT NULL,
  `networkPolicy` VARCHAR(191) NOT NULL DEFAULT 'not_enforced',
  `executionLogJson` LONGTEXT NOT NULL,
  `createdByUserId` VARCHAR(191) NOT NULL,
  `lastVerifiedAt` DATETIME(3) NULL,
  `destroyedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioWorkspace_companyId_projectId_createdAt_idx` (`companyId`, `projectId`, `createdAt`),
  INDEX `TechnologyStudioWorkspace_agentSessionId_idx` (`agentSessionId`),
  INDEX `TechnologyStudioWorkspace_status_idx` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioRun` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NULL,
  `runType` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'queued',
  `command` LONGTEXT NULL,
  `summary` LONGTEXT NULL,
  `evidenceJson` LONGTEXT NOT NULL,
  `artifactId` VARCHAR(191) NULL,
  `commitSha` VARCHAR(191) NULL,
  `exitCode` INTEGER NULL,
  `startedAt` DATETIME(3) NULL,
  `completedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioRun_companyId_projectId_createdAt_idx` (`companyId`, `projectId`, `createdAt`),
  INDEX `TechnologyStudioRun_workspaceId_idx` (`workspaceId`),
  INDEX `TechnologyStudioRun_runType_status_idx` (`runType`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioGate` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `candidateId` VARCHAR(191) NULL,
  `gateType` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'not_verified',
  `summary` LONGTEXT NULL,
  `evidenceJson` LONGTEXT NOT NULL,
  `checkedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioGate_companyId_projectId_checkedAt_idx` (`companyId`, `projectId`, `checkedAt`),
  INDEX `TechnologyStudioGate_candidateId_gateType_idx` (`candidateId`, `gateType`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioReleaseCandidate` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `version` VARCHAR(191) NOT NULL,
  `commitSha` VARCHAR(191) NOT NULL,
  `artifactId` VARCHAR(191) NOT NULL,
  `artifactChecksum` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
  `stagingUrl` LONGTEXT NULL,
  `stagingStatus` VARCHAR(191) NOT NULL DEFAULT 'not_started',
  `gatesJson` LONGTEXT NOT NULL,
  `deploymentTarget` VARCHAR(191) NOT NULL,
  `deploymentPlanJson` LONGTEXT NOT NULL,
  `planHash` VARCHAR(191) NOT NULL,
  `createdByUserId` VARCHAR(191) NOT NULL,
  `invalidatedAt` DATETIME(3) NULL,
  `invalidationReason` LONGTEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `TechnologyStudioReleaseCandidate_companyId_projectId_version_key` (`companyId`, `projectId`, `version`),
  INDEX `TechnologyStudioReleaseCandidate_companyId_projectId_createdAt_idx` (`companyId`, `projectId`, `createdAt`),
  INDEX `TechnologyStudioReleaseCandidate_status_idx` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioApproval` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `candidateId` VARCHAR(191) NOT NULL,
  `approvalId` VARCHAR(191) NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
  `commitSha` VARCHAR(191) NOT NULL,
  `artifactId` VARCHAR(191) NOT NULL,
  `artifactChecksum` VARCHAR(191) NOT NULL,
  `deploymentTarget` VARCHAR(191) NOT NULL,
  `deploymentPlanJson` LONGTEXT NOT NULL,
  `planHash` VARCHAR(191) NOT NULL,
  `bindingHash` VARCHAR(191) NOT NULL,
  `requestedByUserId` VARCHAR(191) NOT NULL,
  `reviewedByUserId` VARCHAR(191) NULL,
  `reviewedAt` DATETIME(3) NULL,
  `responseNote` LONGTEXT NULL,
  `expiresAt` DATETIME(3) NULL,
  `invalidatedAt` DATETIME(3) NULL,
  `invalidationReason` LONGTEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioApproval_companyId_projectId_status_idx` (`companyId`, `projectId`, `status`),
  INDEX `TechnologyStudioApproval_candidateId_status_idx` (`candidateId`, `status`),
  INDEX `TechnologyStudioApproval_bindingHash_idx` (`bindingHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `TechnologyStudioEvent` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `projectId` VARCHAR(191) NOT NULL,
  `type` VARCHAR(191) NOT NULL,
  `actorUserId` VARCHAR(191) NULL,
  `agentId` VARCHAR(191) NULL,
  `taskId` VARCHAR(191) NULL,
  `runId` VARCHAR(191) NULL,
  `summary` LONGTEXT NOT NULL,
  `dataJson` LONGTEXT NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `TechnologyStudioEvent_companyId_projectId_createdAt_idx` (`companyId`, `projectId`, `createdAt`),
  INDEX `TechnologyStudioEvent_type_createdAt_idx` (`type`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;