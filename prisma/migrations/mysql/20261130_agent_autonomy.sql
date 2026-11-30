-- Risk-based autonomy for agents.
--
-- Autonomy was previously unenforceable: no column existed, so no agent could
-- declare a level and nothing could restrict one. These columns back
-- src/lib/governance/autonomy.ts.
--
-- Both are additive and NULL/defaulted, so the change is safe on a live table.
-- Existing rows receive autonomyLevel = 1 (observe) deliberately: the migration
-- must not grant every pre-existing agent autonomous operation.

ALTER TABLE `Agent`
  ADD COLUMN `autonomyLevel` INT NULL DEFAULT 1,
  ADD COLUMN `forbiddenActions` TEXT NOT NULL DEFAULT '[]';
