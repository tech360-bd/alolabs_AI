-- Rollback of 20261129_super_admin_service_registry.sql
-- Drops the Super Admin service registry table. Additive feature only —
-- no other tables are touched. Verify the table is empty (or the data is
-- disposable) before running in production.

DROP TABLE IF EXISTS `SuperAdminServiceEntry`;
