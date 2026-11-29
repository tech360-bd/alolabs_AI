import { clientRoute, badRequest } from '@/lib/portal/auth';
import { db } from '@/lib/db';
import { ensureIndustryTemplateCatalog, decodeTemplateConfig } from '@/lib/industry/catalog';
import { recommendIndustryTemplates, type RecommendationInput, type IndustryTemplateSeed } from '@/lib/industry/templates';
import { z } from 'zod';

const ProfileSchema = z.object({
  industrySlug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  businessStage: z.enum(['starting', 'growing', 'established', 'transforming']).default('established'),
  goals: z.array(z.string().trim().min(2).max(120)).max(10).default([]),
  currentServices: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  challenges: z.array(z.string().trim().min(2).max(120)).max(10).default([]),
}).strict();

function parseJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

function safeArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Read the authenticated tenant's saved profile and its latest recommendations. */
export const GET = clientRoute(async (ctx) => {
  const [profile, recommendations] = await Promise.all([
    db.industryProfile.findUnique({ where: { companyId: ctx.companyId } }),
    db.industryRecommendation.findMany({
      where: { companyId: ctx.companyId }, orderBy: { createdAt: 'desc' }, take: 20,
      include: { template: { select: { slug: true, name: true, version: true, segment: true, summary: true } } },
    }),
  ]);
  return {
    profile: profile ? {
      industrySlug: profile.industrySlug, businessStage: profile.businessStage,
      goals: safeArray(parseJson(profile.goalsJson)), currentServices: safeArray(parseJson(profile.servicesJson)),
      challenges: safeArray(parseJson(profile.challengesJson)),
    } : null,
    recommendations: recommendations.map((item) => ({
      id: item.id, template: item.template, templateVersion: item.templateVersion, score: item.score,
      rationale: safeArray(parseJson(item.rationaleJson)), services: safeArray(parseJson(item.servicesJson)),
      status: item.status, createdAt: item.createdAt,
    })),
  };
});

/** Save industry evidence and persist an explainable ranked recommendation set. */
export const POST = clientRoute(async (ctx) => {
  let raw: unknown;
  try { raw = await ctx.request.json(); } catch { throw badRequest('A JSON body is required.'); }
  const parsed = ProfileSchema.safeParse(raw);
  if (!parsed.success) throw badRequest('Industry profile is invalid.');
  const input: RecommendationInput = parsed.data;

  await ensureIndustryTemplateCatalog();
  const rows = await db.industryTemplate.findMany({ where: { status: 'published' }, orderBy: [{ slug: 'asc' }, { version: 'desc' }] });
  const latestBySlug = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!latestBySlug.has(row.slug)) latestBySlug.set(row.slug, row);
  const templates: IndustryTemplateSeed[] = [...latestBySlug.values()].map((row) => {
    const config = decodeTemplateConfig(row.configJson);
    return {
      slug: row.slug, name: row.name, segment: row.segment, summary: row.summary,
      keywords: safeArray(config.keywords), suggestedServices: safeArray(config.suggestedServices),
      onboardingQuestions: safeArray(config.onboardingQuestions), workflow: safeArray(config.workflow), kpis: safeArray(config.kpis),
    };
  });
  if (!templates.some((template) => template.slug === input.industrySlug)) throw badRequest('Selected industry is not available.');

  const ranking = recommendIndustryTemplates(templates, input).slice(0, 5);
  const sourceProfileJson = JSON.stringify(input);
  const saved = await db.$transaction(async (tx) => {
    await tx.industryProfile.upsert({
      where: { companyId: ctx.companyId },
      create: { companyId: ctx.companyId, industrySlug: input.industrySlug, businessStage: input.businessStage, goalsJson: JSON.stringify(input.goals), servicesJson: JSON.stringify(input.currentServices), challengesJson: JSON.stringify(input.challenges) },
      update: { industrySlug: input.industrySlug, businessStage: input.businessStage, goalsJson: JSON.stringify(input.goals), servicesJson: JSON.stringify(input.currentServices), challengesJson: JSON.stringify(input.challenges) },
    });
    await tx.industryRecommendation.updateMany({ where: { companyId: ctx.companyId, status: 'suggested' }, data: { status: 'superseded' } });
    const created = [];
    for (const item of ranking) {
      const template = latestBySlug.get(item.template.slug)!;
      created.push(await tx.industryRecommendation.create({
        data: {
          companyId: ctx.companyId, templateId: template.id, templateVersion: template.version, score: item.score,
          rationaleJson: JSON.stringify(item.rationale), servicesJson: JSON.stringify(item.template.suggestedServices), sourceProfileJson,
        },
      }));
    }
    await tx.auditLog.create({ data: { userId: ctx.userId, action: 'industry.recommendations_generated', resource: 'IndustryRecommendation', details: JSON.stringify({ industrySlug: input.industrySlug, count: created.length }) } });
    return created;
  });
  return {
    profile: input,
    recommendations: ranking.map((item, index) => ({
      id: saved[index].id, slug: item.template.slug, name: item.template.name, segment: item.template.segment,
      score: item.score, rationale: item.rationale, services: item.template.suggestedServices,
      templateVersion: latestBySlug.get(item.template.slug)!.version,
    })),
  };
});
