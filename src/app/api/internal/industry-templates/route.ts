import { db } from '@/lib/db';
import { InternalError, internalRoute, readJsonBody } from '@/lib/internal/auth';

const INDUSTRY_TEMPLATE_ADMIN_ROLES = ['super_admin', 'platform_super_admin'] as const;
import { ensureIndustryTemplateCatalog } from '@/lib/industry/catalog';
import { validateIndustryTemplateConfig } from '@/lib/industry/templates';

/** Versioned template authoring for authorized ALO Labs staff. */
export const GET = internalRoute(INDUSTRY_TEMPLATE_ADMIN_ROLES, async () => {
  await ensureIndustryTemplateCatalog();
  const templates = await db.industryTemplate.findMany({ orderBy: [{ slug: 'asc' }, { version: 'desc' }] });
  return { templates };
});

export const POST = internalRoute(INDUSTRY_TEMPLATE_ADMIN_ROLES, async (ctx) => {
  const body = await readJsonBody(ctx.request);
  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const segment = typeof body.segment === 'string' ? body.segment.trim() : '';
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || name.length < 2 || name.length > 120 || segment.length > 80 || summary.length > 1000) {
    throw new InternalError(400, 'Valid slug and name are required; segment and summary must be bounded text.');
  }
  const config = body.config;
  if (!config || typeof config !== 'object' || Array.isArray(config) || JSON.stringify(config).length > 20_000) {
    throw new InternalError(400, 'config must be a JSON object no larger than 20 KB.');
  }
  const configError = validateIndustryTemplateConfig(config);
  if (configError) throw new InternalError(400, configError);
  const latest = await db.industryTemplate.findFirst({ where: { slug }, orderBy: { version: 'desc' }, select: { version: true } });
  const template = await db.industryTemplate.create({
    data: { slug, version: (latest?.version ?? 0) + 1, name, segment, summary, configJson: JSON.stringify(config), status: 'draft', createdBy: ctx.userId },
  });
  await db.auditLog.create({ data: { userId: ctx.userId, action: 'industry_template.version_created', resource: 'IndustryTemplate', details: JSON.stringify({ slug, version: template.version }) } });
  return { template };
});
