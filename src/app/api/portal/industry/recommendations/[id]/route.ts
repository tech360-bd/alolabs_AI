import { clientRoute, badRequest, notFound } from '@/lib/portal/auth';
import { db } from '@/lib/db';
import { z } from 'zod';

const ActionSchema = z.object({ status: z.enum(['accepted', 'dismissed']) }).strict();

/** Client decisions are tenant-scoped; a foreign recommendation is indistinguishable from a missing one. */
export const PATCH = clientRoute<{ id: string }>(async (ctx, { id }) => {
  let raw: unknown;
  try { raw = await ctx.request.json(); } catch { throw badRequest('A JSON body is required.'); }
  const parsed = ActionSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('status must be accepted or dismissed.');
  const changed = await db.industryRecommendation.updateMany({
    where: { id, companyId: ctx.companyId, status: { in: ['suggested', 'accepted', 'dismissed'] } },
    data: { status: parsed.data.status },
  });
  if (!changed.count) throw notFound();
  const recommendation = await db.industryRecommendation.findFirst({
    where: { id, companyId: ctx.companyId }, select: { id: true, status: true, templateVersion: true },
  });
  await db.auditLog.create({ data: { userId: ctx.userId, action: `industry.recommendation_${parsed.data.status}`, resource: 'IndustryRecommendation', details: JSON.stringify({ recommendationId: id, templateVersion: recommendation?.templateVersion }) } });
  return { recommendation };
});
