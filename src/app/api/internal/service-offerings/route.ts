import { db } from '@/lib/db';
import { CLIENT_SERVICE_ROLES, InternalError, PLATFORM_ADMIN_ROLES, internalRoute, readJsonBody } from '@/lib/internal/auth';
import { ensureServiceCatalogue } from '@/lib/client-services/operations';
import { findInternalDetail } from '@/lib/client-services/client-safe';

/** GET /api/internal/service-offerings — the catalogue, including internal fulfilment hints. */
export const GET = internalRoute(CLIENT_SERVICE_ROLES, async () => {
  await ensureServiceCatalogue();
  return { offerings: await db.serviceOffering.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }) };
});

const TEXT = ['name', 'category', 'summary', 'description', 'scope', 'deliveryTimeframe', 'terms'] as const;
const PRICING_MODELS = ['fixed', 'starting_at', 'quote', 'subscription', 'hourly', 'retainer', 'usage_based'] as const;

/** POST /api/internal/service-offerings — add a configurable offer without replacing existing records. */
export const POST = internalRoute(PLATFORM_ADMIN_ROLES, async (ctx) => {
  const body = await readJsonBody(ctx.request);
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new InternalError(400, 'slug must use lowercase letters, numbers and hyphens.');

  const textFields = ['name', 'category', 'summary', 'description'] as const;
  const limits: Record<(typeof TEXT)[number], number> = {
    name: 160, category: 80, summary: 500, description: 4000, scope: 4000, deliveryTimeframe: 250, terms: 4000,
  };
  const data: Record<string, unknown> = {};
  for (const field of textFields) {
    if (typeof body[field] !== 'string' || !(body[field] as string).trim()) throw new InternalError(400, `${field} is required.`);
  }
  for (const field of TEXT) {
    if (typeof body[field] === 'string') data[field] = (body[field] as string).trim().slice(0, limits[field]);
  }
  for (const field of ['benefits', 'deliverables'] as const) {
    const value = body[field] === undefined ? [] : body[field];
    if (!Array.isArray(value) || value.length > 20 || value.some((item) => typeof item !== 'string' || !item.trim() || item.length > 500)) {
      throw new InternalError(400, `${field} must be an array of up to 20 non-empty strings (500 characters each).`);
    }
    data[field] = JSON.stringify(value.map((item: string) => item.trim()));
  }

  const findings = findInternalDetail([...TEXT.map((field) => String(data[field] ?? '')), ...['benefits', 'deliverables'].flatMap((field) => {
    try { return JSON.parse(String(data[field])) as string[]; } catch { return []; }
  })].join('\n'));
  if (findings.length) throw new InternalError(422, `Catalogue copy must not refer to internal systems (${findings.map((f) => `${f.label}: "${f.excerpt}"`).join('; ')}).`);

  const pricingModel = body.pricingModel === undefined ? 'quote' : String(body.pricingModel);
  if (!PRICING_MODELS.includes(pricingModel as (typeof PRICING_MODELS)[number])) throw new InternalError(400, 'Invalid pricingModel.');
  const amount = body.priceAmount === undefined || body.priceAmount === null
    ? null
    : typeof body.priceAmount === 'number' ? body.priceAmount : Number.NaN;
  if (amount !== null && (!Number.isFinite(amount) || amount < 0)) throw new InternalError(400, 'priceAmount must be a non-negative number.');
  if (['quote', 'usage_based'].includes(pricingModel) && amount !== null) throw new InternalError(400, 'Quote and usage-based services must not have a fixed listed amount.');
  if (!['quote', 'usage_based'].includes(pricingModel) && amount === null) throw new InternalError(400, 'This pricing model requires priceAmount.');

  const allowedIntervals = ['month', 'year', 'hour'] as const;
  const billingInterval = allowedIntervals.includes(body.billingInterval as (typeof allowedIntervals)[number])
    ? body.billingInterval as (typeof allowedIntervals)[number]
    : null;
  if (body.billingInterval !== undefined && body.billingInterval !== null && billingInterval === null) throw new InternalError(400, 'billingInterval must be month, year or hour.');
  if (['subscription', 'retainer'].includes(pricingModel) && !['month', 'year'].includes(String(billingInterval))) {
    throw new InternalError(400, 'Subscription and retainer pricing requires a month or year billingInterval.');
  }
  if (pricingModel === 'hourly' && billingInterval !== 'hour') throw new InternalError(400, 'Hourly pricing requires billingInterval=hour.');
  if (['fixed', 'quote', 'usage_based'].includes(pricingModel) && billingInterval !== null) {
    throw new InternalError(400, 'This pricing model does not accept a billingInterval.');
  }
  if (pricingModel === 'starting_at' && billingInterval === 'hour') throw new InternalError(400, 'Starting-price offers may use month or year, not hour.');

  const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) throw new InternalError(400, 'currency must be a three-letter ISO currency code.');
  const sortOrder = body.sortOrder === undefined ? 0 : Number(body.sortOrder);
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) throw new InternalError(400, 'sortOrder must be a non-negative integer.');
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') throw new InternalError(400, 'isActive must be a boolean.');

  const existing = await db.serviceOffering.findUnique({ where: { slug }, select: { id: true } });
  if (existing) throw new InternalError(409, 'A service with this slug already exists.');

  const fulfilment = body.internalFulfilment && typeof body.internalFulfilment === 'object' && !Array.isArray(body.internalFulfilment)
    ? body.internalFulfilment as Record<string, unknown>
    : {};
  const serviceLine = typeof fulfilment.serviceLine === 'string' && /^[a-z0-9-]{1,80}$/.test(fulfilment.serviceLine)
    ? fulfilment.serviceLine
    : slug;

  try {
    const offering = await db.serviceOffering.create({
      data: {
        slug,
        name: data.name as string,
        category: data.category as string,
        summary: data.summary as string,
        description: data.description as string,
        scope: String(data.scope ?? ''),
        deliveryTimeframe: String(data.deliveryTimeframe ?? ''),
        terms: String(data.terms ?? ''),
        benefits: String(data.benefits),
        deliverables: String(data.deliverables),
        pricingModel,
        priceAmount: amount,
        currency,
        billingInterval,
        isActive: body.isActive === undefined ? true : body.isActive,
        sortOrder,
        internalFulfilment: JSON.stringify({ serviceLine }),
      },
    });
    return { offering };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      throw new InternalError(409, 'A service with this slug already exists.');
    }
    throw error;
  }
});

/**
 * PATCH /api/internal/service-offerings — edit a catalogue entry. Body: { slug, ...fields }.
 * Client-facing copy is checked so the catalogue can never advertise internal detail.
 */
export const PATCH = internalRoute(PLATFORM_ADMIN_ROLES, async (ctx) => {
  const body = await readJsonBody(ctx.request);
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  if (!slug) throw new InternalError(400, 'slug is required.');
  const existing = await db.serviceOffering.findUnique({
    where: { slug },
    select: { id: true, pricingModel: true, priceAmount: true, billingInterval: true },
  });
  if (!existing) throw new InternalError(404, 'Service not found.');

  const data: Record<string, unknown> = {};
  const limits: Record<(typeof TEXT)[number], number> = {
    name: 160, category: 80, summary: 500, description: 4000, scope: 4000, deliveryTimeframe: 250, terms: 4000,
  };
  for (const field of TEXT) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'string') throw new InternalError(400, `${field} must be text.`);
    data[field] = (body[field] as string).trim().slice(0, limits[field]);
  }
  for (const field of ['benefits', 'deliverables'] as const) {
    if (body[field] === undefined) continue;
    if (!Array.isArray(body[field]) || body[field].length > 20 || body[field].some((item) => typeof item !== 'string' || !item.trim() || item.length > 500)) {
      throw new InternalError(400, `${field} must be an array of up to 20 non-empty strings (500 characters each).`);
    }
    data[field] = JSON.stringify((body[field] as string[]).map((item) => item.trim()));
  }
  const publicText = [
    ...TEXT.map((field) => String(data[field] ?? '')),
    ...(['benefits', 'deliverables'] as const).flatMap((field) => body[field] === undefined ? [] : body[field] as string[]),
  ].join('\n');
  const findings = findInternalDetail(publicText);
  if (findings.length) throw new InternalError(422, `Catalogue copy must not refer to internal systems (${findings.map((f) => `${f.label}: "${f.excerpt}"`).join('; ')}).`);

  const pricingModel = body.pricingModel === undefined ? existing.pricingModel : String(body.pricingModel);
  if (!PRICING_MODELS.includes(pricingModel as (typeof PRICING_MODELS)[number])) throw new InternalError(400, 'Invalid pricingModel.');
  let amount: number | null = existing.priceAmount === null ? null : Number(existing.priceAmount);
  if (body.priceAmount !== undefined) {
    if (body.priceAmount !== null && typeof body.priceAmount !== 'number') throw new InternalError(400, 'priceAmount must be a non-negative number or null.');
    amount = body.priceAmount as number | null;
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) throw new InternalError(400, 'priceAmount must be a non-negative number or null.');
    data.priceAmount = amount;
  }
  const allowedIntervals = ['month', 'year', 'hour'] as const;
  let billingInterval: string | null = existing.billingInterval;
  if (body.billingInterval !== undefined) {
    if (body.billingInterval !== null && !allowedIntervals.includes(body.billingInterval as (typeof allowedIntervals)[number])) {
      throw new InternalError(400, 'billingInterval must be month, year, hour or null.');
    }
    billingInterval = body.billingInterval as string | null;
    data.billingInterval = billingInterval;
  }
  if (['quote', 'usage_based'].includes(pricingModel) && amount !== null) throw new InternalError(400, 'Quote and usage-based services must not have a fixed listed amount.');
  if (!['quote', 'usage_based'].includes(pricingModel) && amount === null) throw new InternalError(400, 'This pricing model requires priceAmount.');
  if (['subscription', 'retainer'].includes(pricingModel) && !['month', 'year'].includes(String(billingInterval))) {
    throw new InternalError(400, 'Subscription and retainer pricing requires a month or year billingInterval.');
  }
  if (pricingModel === 'hourly' && billingInterval !== 'hour') throw new InternalError(400, 'Hourly pricing requires billingInterval=hour.');
  if (['fixed', 'quote', 'usage_based'].includes(pricingModel) && billingInterval !== null) {
    throw new InternalError(400, 'This pricing model does not accept a billingInterval.');
  }
  if (pricingModel === 'starting_at' && billingInterval === 'hour') throw new InternalError(400, 'Starting-price offers may use month or year, not hour.');
  if (body.pricingModel !== undefined) data.pricingModel = pricingModel;

  if (body.currency !== undefined) {
    if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/i.test(body.currency.trim())) throw new InternalError(400, 'currency must be a three-letter ISO currency code.');
    data.currency = body.currency.trim().toUpperCase();
  }
  if (body.sortOrder !== undefined) {
    const sortOrder = Number(body.sortOrder);
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) throw new InternalError(400, 'sortOrder must be a non-negative integer.');
    data.sortOrder = sortOrder;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') throw new InternalError(400, 'isActive must be a boolean.');
    data.isActive = body.isActive;
  }
  if (body.internalFulfilment !== undefined) {
    if (!body.internalFulfilment || typeof body.internalFulfilment !== 'object' || Array.isArray(body.internalFulfilment)) {
      throw new InternalError(400, 'internalFulfilment must be an object.');
    }
    const fulfilment = body.internalFulfilment as Record<string, unknown>;
    const serviceLine = fulfilment.serviceLine;
    if (typeof serviceLine !== 'string' || !/^[a-z0-9-]{1,80}$/.test(serviceLine)) throw new InternalError(400, 'internalFulfilment.serviceLine is invalid.');
    data.internalFulfilment = JSON.stringify({ serviceLine });
  }

  if (!Object.keys(data).length) throw new InternalError(400, 'Nothing to update.');
  return { offering: await db.serviceOffering.update({ where: { slug }, data }) };
});
