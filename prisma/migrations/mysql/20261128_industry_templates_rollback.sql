-- Rollback for 20261128_industry_templates.sql. Removes only the additive tables.
-- Requires the application to stop using industry recommendations before rollback.
DROP TABLE IF EXISTS `IndustryRecommendation`;
DROP TABLE IF EXISTS `IndustryProfile`;
DROP TABLE IF EXISTS `IndustryTemplate`;
