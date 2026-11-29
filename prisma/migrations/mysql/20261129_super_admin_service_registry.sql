-- Super Admin "Add Anything" Service Registry
-- Date: 2026-11-29
-- Additive only. Paired rollback: 20261129_super_admin_service_registry_rollback.sql
-- Source of truth for the columns: model SuperAdminServiceEntry in
-- prisma/schema.prisma / prisma/schema.mysql.prisma.

CREATE TABLE IF NOT EXISTS `SuperAdminServiceEntry` (
  `id` VARCHAR(191) NOT NULL,
  `slug` VARCHAR(191) NOT NULL,
  `displayName` VARCHAR(191) NOT NULL,
  `category` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(191) NOT NULL DEFAULT 'self-hosted-stack',
  `baseUrl` LONGTEXT NULL,
  `licenseSpdx` VARCHAR(191) NULL,
  `licenseClass` VARCHAR(191) NOT NULL,
  `strategy` VARCHAR(191) NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
  `credentialRef` LONGTEXT NULL,
  `notes` LONGTEXT NULL,
  `metadataJson` LONGTEXT NULL,
  `upstreamRepo` LONGTEXT NULL,
  `createdBy` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `SuperAdminServiceEntry_slug_key` (`slug`),
  INDEX `SuperAdminServiceEntry_category_status_idx` (`category`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
