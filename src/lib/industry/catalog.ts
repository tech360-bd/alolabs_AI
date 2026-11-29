import { db } from '@/lib/db';
import { INDUSTRY_TEMPLATES, templateConfig, type IndustryTemplateSeed } from '@/lib/industry/templates';

/** Idempotently backfill the initial, published catalog without overwriting edits. */
export async function ensureIndustryTemplateCatalog(): Promise<void> {
  const existing = await db.industryTemplate.findMany({ where: { slug: { in: INDUSTRY_TEMPLATES.map((t) => t.slug) } }, select: { slug: true, version: true } });
  const keys = new Set(existing.map((row) => `${row.slug}:${row.version}`));
  const missing = INDUSTRY_TEMPLATES.filter((template) => !keys.has(`${template.slug}:1`));
  for (const template of missing) {
    await db.industryTemplate.upsert({
      where: { slug_version: { slug: template.slug, version: 1 } },
      create: {
        slug: template.slug, version: 1, name: template.name, segment: template.segment,
        summary: template.summary, configJson: templateConfig(template), status: 'published', publishedAt: new Date(),
      },
      update: {},
    });
  }
}

export function decodeTemplateConfig(configJson: string): Partial<IndustryTemplateSeed> {
  try {
    const parsed: unknown = JSON.parse(configJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Partial<IndustryTemplateSeed>;
  } catch {
    return {};
  }
}
