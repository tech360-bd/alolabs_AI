import { db } from '@/lib/db';
import { InternalError, internalRoute, readJsonBody } from '@/lib/internal/auth';
import { validateIndustryTemplateConfig } from '@/lib/industry/templates';

const INDUSTRY_TEMPLATE_ADMIN_ROLES = ['super_admin', 'platform_super_admin'] as const;

/** Drafts are editable; published content is immutable and requires a new version. */
export const PATCH = internalRoute<{ id: string }>(INDUSTRY_TEMPLATE_ADMIN_ROLES, async (ctx, { id }) => {
  const body = await readJsonBody(ctx.request);
  const current = await db.industryTemplate.findUnique({ where: { id } });
  if (!current) throw new InternalError(404, 'Industry template not found.');
  if (current.status !== 'draft') throw new InternalError(409, 'Only draft versions can be edited. Create a new version instead.');

  const data: Record<string, unknown> = {};
  for (const field of ['name', 'segment', 'summary'] as const) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== 'string' || (body[field] as string).trim().length > (field === 'summary' ? 1000 : 120)) throw new InternalError(400, `Invalid ${field}.`);
      data[field] = (body[field] as string).trim();
    }
  }
  if (body.config !== undefined) {
    if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config) || JSON.stringify(body.config).length > 20_000) throw new InternalError(400, 'config must be a JSON object no larger than 20 KB.');
    const configError = validateIndustryTemplateConfig(body.config);
    if (configError) throw new InternalError(400, configError);
    data.configJson = JSON.stringify(body.config);
  }
  if (body.status !== undefined && body.status !== 'published') throw new InternalError(400, 'A draft can only transition to published.');
  if (body.status === 'published') {
    await db.$transaction(async (tx) => {
      await tx.industryTemplate.updateMany({ where: { slug: current.slug, status: 'published' }, data: { status: 'archived' } });
      await tx.industryTemplate.update({ where: { id }, data: { ...data, status: 'published', publishedAt: new Date() } });
      await tx.auditLog.create({ data: { userId: ctx.userId, action: 'industry_template.published', resource: 'IndustryTemplate', details: JSON.stringify({ slug: current.slug, version: current.version }) } });
    });
  } else {
    await db.industryTemplate.update({ where: { id }, data });
  }
  return { template: await db.industryTemplate.findUnique({ where: { id } }) };
});
