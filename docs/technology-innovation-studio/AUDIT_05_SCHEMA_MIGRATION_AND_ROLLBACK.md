# AUDIT_05 — Schema, Forward Migration, and Rollback

## Schema change

Eleven additive Prisma models were added to canonical `prisma/schema.prisma`. The MySQL schema variants were regenerated with the repository's bounded-field generator. No existing model or table is modified by the Studio migration.

Files:

- `prisma/schema.prisma`
- `prisma/schema.mysql.prisma`
- `prisma/schema.mysql.push.prisma`
- `scripts/generate-mysql-schema.ts`
- `prisma/migrations/mysql/20261202_technology_innovation_studio.sql`
- `prisma/migrations/mysql/20261202_technology_innovation_studio_rollback.sql`

The forward SQL creates only the 11 new tables and their unique/index definitions. The paired rollback drops only those tables. Rollback is destructive to Studio data and must only be used after explicit export/disposability review.

## Review notes

- No migration has been applied to any database.
- No schema push has occurred.
- No data backfill is included.
- The rollback pair is required by the repository's migration convention.
- Migration safety check currently passes: 24 forward migrations and 21 rollback files, with no destructive DDL in forward migrations. The checker explicitly allowlists four legacy forward migrations without mechanical rollback pairs and one legacy rollback filename; the Studio migration itself has a matching rollback. This structural check does not execute SQL. Re-run in CI after future migrations.
- Prisma validation/client generation did not complete because the Prisma schema engine download from `binaries.prisma.sh` failed over TLS. Thus model/client parity, exact SQL parity, and production engine compatibility remain **NOT VERIFIED**.

## Operator gate

Before any environment applies the migration: generate and validate the client in a network-capable CI environment, diff SQL against the validated MySQL model, review table size/charset/index behavior, take a tested backup, and obtain explicit DB owner approval. This report does not authorize deployment.
