-- Rollback for 20261130_quota_period_start.sql
--
-- Drops only the column that migration added. No quota data is modified:
-- `quotaUsed` is untouched, so rolling back returns the system to a monotonic
-- counter rather than resetting anyone's usage.

ALTER TABLE `Entitlement` DROP COLUMN `quotaPeriodStart`;
