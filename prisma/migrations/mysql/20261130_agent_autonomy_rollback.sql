-- Rollback for 20261130_agent_autonomy.
--
-- Drops only the two columns that migration added; no data in other columns is
-- touched. Taking this rollback discards every agent's configured autonomy level,
-- so re-applying the forward migration resets all agents to observe (level 1).

ALTER TABLE `Agent`
  DROP COLUMN `forbiddenActions`,
  DROP COLUMN `autonomyLevel`;
