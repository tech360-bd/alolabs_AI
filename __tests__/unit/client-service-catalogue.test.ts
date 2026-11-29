import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICE_CATALOGUE } from '@/lib/client-services/catalogue';
import { priceLabel } from '@/components/portal/service-view';

const catalogueDb = vi.hoisted(() => ({ findMany: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { serviceOffering: catalogueDb } }));

describe('client service catalogue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalogueDb.findMany.mockResolvedValue([]);
    catalogueDb.create.mockResolvedValue({});
  });

  it('publishes 25 distinct service families without inventing prices', () => {
    expect(SERVICE_CATALOGUE).toHaveLength(25);
    expect(new Set(SERVICE_CATALOGUE.map((service) => service.slug)).size).toBe(25);
    expect(new Set(SERVICE_CATALOGUE.map((service) => service.sortOrder)).size).toBe(25);

    for (const service of SERVICE_CATALOGUE) {
      expect(service.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(service.name.trim()).not.toBe('');
      expect(service.category.trim()).not.toBe('');
      expect(service.summary.trim()).not.toBe('');
      expect(service.description.trim()).not.toBe('');
      expect(service.deliverables.length).toBeGreaterThan(0);
      expect(service.internalFulfilment.serviceLine).not.toBe('');
      if (service.pricingModel === 'quote') expect(service.priceAmount).toBeNull();
      if (service.priceAmount !== null) expect(service.priceAmount).toBeGreaterThanOrEqual(0);
    }
  });

  it('covers the missing strategy, studio, channel and operations service families', () => {
    const slugs = new Set(SERVICE_CATALOGUE.map((service) => service.slug));
    const required = [
      'digital-strategy-consulting',
      'brand-identity',
      'website-design-development',
      'seo-studio',
      'ai-search-visibility',
      'digital-advertising',
      'social-studio',
      'email-marketing',
      'lead-engine',
      'ecommerce-growth',
      'affiliate-partner-marketing',
      'public-relations-reputation',
      'local-business-marketing',
      'webinars-events-community',
      'analytics-revenue-intelligence',
      'domain-hosting-cloud-operations',
      'creative-production',
      'video-studio',
      'photography-digital-image',
    ];

    for (const slug of required) expect(slugs.has(slug), `${slug} is present`).toBe(true);
  });

  it('idempotently provisions missing entries without overwriting staff edits', async () => {
    catalogueDb.findMany.mockResolvedValueOnce([{ slug: 'business-process-automation' }]);
    const { ensureServiceCatalogue } = await import('@/lib/client-services/operations');
    await ensureServiceCatalogue();

    expect(catalogueDb.create).toHaveBeenCalledTimes(24);
    expect(catalogueDb.create).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ slug: 'business-process-automation' }),
    }));
    expect(catalogueDb.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ slug: 'seo-studio', pricingModel: 'quote', priceAmount: null }),
    }));
  });

  it('ignores only a duplicate-slug race and surfaces other database failures', async () => {
    const { ensureServiceCatalogue } = await import('@/lib/client-services/operations');
    catalogueDb.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(ensureServiceCatalogue()).resolves.toBeUndefined();

    catalogueDb.findMany.mockResolvedValueOnce([]);
    catalogueDb.create.mockReset();
    catalogueDb.create.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(ensureServiceCatalogue()).rejects.toThrow('database unavailable');
  });

  it('labels fixed, hourly, recurring, retainer and usage-based prices honestly', () => {
    expect(priceLabel({ type: 'quote', amount: null, currency: 'USD', interval: null })).toBe('Priced by quotation');
    expect(priceLabel({ type: 'hourly', amount: 80, currency: 'USD', interval: 'hour' })).toContain('/ hour');
    expect(priceLabel({ type: 'subscription', amount: 120, currency: 'USD', interval: 'month' })).toContain('/ month');
    expect(priceLabel({ type: 'retainer', amount: 1500, currency: 'USD', interval: 'month' })).toContain('retainer');
    expect(priceLabel({ type: 'usage_based', amount: null, currency: 'USD', interval: null })).toBe('Usage-based pricing');
  });
});
