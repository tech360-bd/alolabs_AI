-- Track the entitlement quota window.
-- Date: 2026-11-30
--
-- Why: `Entitlement.quotaPeriod` ("monthly" | "daily" | "total") was stored but
-- never read, so `quotaUsed` only ever increased — a monthly quota was really a
-- lifetime quota. `src/lib/api/quota-service.ts` now rolls the window, and it
-- needs to know when the current window began.
--
-- This migration adds ONE nullable column. It is NON-DESTRUCTIVE: no row is
-- rewritten, no default is backfilled, and existing rows are unaffected. A NULL
-- `quotaPeriodStart` means "window never opened", which the service treats as
-- "start counting from the next charge" rather than "reset to zero" — so no
-- tenant silently regains quota by being migrated.
--
-- No index is added: the column is only read after a lookup by the existing
-- UNIQUE (companyId, serviceId) key.
--
-- Rollback: 20261130_quota_period_start_rollback.sql

ALTER TABLE `Entitlement`
  ADD COLUMN `quotaPeriodStart` DATETIME(3) NULL;
