import { clientRoute } from '@/lib/portal/auth';
import { db } from '@/lib/db';
import { decodeTemplateConfig, ensureIndustryTemplateCatalog } from '@/lib/industry/catalog';

/** Client-safe industry list for onboarding; only published templates are exposed. */
export const GET = clientRoute(async () => {
  await ensureIndustryTemplateCatalog();
  const rows = await db.industryTemplate.findMany({ where: { status: 'published' }, orderBy: [{ name: 'asc' }, { version: 'desc' }] });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!latest.has(row.slug)) latest.set(row.slug, row);
  return {
    templates: [...latest.values()].map((row) => {
      const config = decodeTemplateConfig(row.configJson);
      return {
        slug: row.slug, name: row.name, segment: row.segment, summary: row.summary, version: row.version,
        onboardingQuestions: Array.isArray(config.onboardingQuestions) ? config.onboardingQuestions : [],
      };
    }),
  };
});
