-- Persistent, versioned industry templates and tenant-scoped recommendation evidence.
-- Additive only; existing customer records are not updated or removed.
CREATE TABLE IF NOT EXISTS `IndustryTemplate` (
  `id` VARCHAR(191) NOT NULL,
  `slug` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `name` VARCHAR(191) NOT NULL,
  `segment` VARCHAR(191) NOT NULL DEFAULT '',
  `summary` LONGTEXT NOT NULL DEFAULT (''),
  `configJson` LONGTEXT NOT NULL DEFAULT ('{}'),
  `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
  `publishedAt` DATETIME(3) NULL,
  `createdBy` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `IndustryTemplate_slug_version_key` (`slug`, `version`),
  INDEX `IndustryTemplate_status_segment_idx` (`status`, `segment`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `IndustryProfile` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `industrySlug` VARCHAR(191) NOT NULL,
  `businessStage` VARCHAR(191) NOT NULL DEFAULT 'established',
  `goalsJson` LONGTEXT NOT NULL DEFAULT ('[]'),
  `servicesJson` LONGTEXT NOT NULL DEFAULT ('[]'),
  `challengesJson` LONGTEXT NOT NULL DEFAULT ('[]'),
  `updatedAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `IndustryProfile_companyId_key` (`companyId`),
  INDEX `IndustryProfile_industrySlug_idx` (`industrySlug`),
  CONSTRAINT `IndustryProfile_companyId_fkey` FOREIGN KEY (`companyId`) REFERENCES `Company` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `IndustryRecommendation` (
  `id` VARCHAR(191) NOT NULL,
  `companyId` VARCHAR(191) NOT NULL,
  `templateId` VARCHAR(191) NOT NULL,
  `templateVersion` INTEGER NOT NULL,
  `score` INTEGER NOT NULL,
  `rationaleJson` LONGTEXT NOT NULL DEFAULT ('[]'),
  `servicesJson` LONGTEXT NOT NULL DEFAULT ('[]'),
  `sourceProfileJson` LONGTEXT NOT NULL DEFAULT ('{}'),
  `status` VARCHAR(191) NOT NULL DEFAULT 'suggested',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `IndustryRecommendation_companyId_status_createdAt_idx` (`companyId`, `status`, `createdAt`),
  INDEX `IndustryRecommendation_templateId_templateVersion_idx` (`templateId`, `templateVersion`),
  CONSTRAINT `IndustryRecommendation_companyId_fkey` FOREIGN KEY (`companyId`) REFERENCES `Company` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `IndustryRecommendation_templateId_fkey` FOREIGN KEY (`templateId`) REFERENCES `IndustryTemplate` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
