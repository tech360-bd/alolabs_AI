-- Rollback of 20261202_technology_innovation_studio.sql
-- Drops only the additive Technology Innovation Studio tables. No existing
-- ALO LABS table is touched. Verify that studio data is disposable (or
-- exported) before running in production.

DROP TABLE IF EXISTS `TechnologyStudioEvent`;
DROP TABLE IF EXISTS `TechnologyStudioApproval`;
DROP TABLE IF EXISTS `TechnologyStudioReleaseCandidate`;
DROP TABLE IF EXISTS `TechnologyStudioGate`;
DROP TABLE IF EXISTS `TechnologyStudioRun`;
DROP TABLE IF EXISTS `TechnologyStudioWorkspace`;
DROP TABLE IF EXISTS `TechnologyStudioTask`;
DROP TABLE IF EXISTS `TechnologyStudioMessage`;
DROP TABLE IF EXISTS `TechnologyStudioConversation`;
DROP TABLE IF EXISTS `TechnologyStudioAgentAssignment`;
DROP TABLE IF EXISTS `TechnologyStudioProject`;
