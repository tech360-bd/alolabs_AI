import { describe, expect, it } from 'vitest';
import { SERVICE_CATALOGUE } from '@/lib/client-services/catalogue';
import { INDUSTRY_TEMPLATES, recommendIndustryTemplates, templateConfig, validateIndustryTemplateConfig, type RecommendationInput } from '@/lib/industry/templates';

describe('industry template catalog and explainable recommendations', () => {
  it('defines forty unique, usable templates with onboarding and operational content', () => {
    expect(INDUSTRY_TEMPLATES).toHaveLength(40);
    expect(new Set(INDUSTRY_TEMPLATES.map((template) => template.slug)).size).toBe(40);
    for (const template of INDUSTRY_TEMPLATES) {
      expect(template.name.length).toBeGreaterThan(2);
      expect(template.keywords.length).toBeGreaterThan(0);
      expect(template.suggestedServices.length).toBeGreaterThan(0);
      expect(template.suggestedServices.every((slug) => SERVICE_CATALOGUE.some((service) => service.slug === slug))).toBe(true);
      expect(template.onboardingQuestions.length).toBeGreaterThanOrEqual(3);
      expect(template.workflow.length).toBeGreaterThanOrEqual(4);
      expect(template.kpis.length).toBeGreaterThan(0);
    }
  });

  it('accepts the seeded config shape and rejects invented service identifiers', () => {
    expect(validateIndustryTemplateConfig(JSON.parse(templateConfig(INDUSTRY_TEMPLATES[0])))).toBeNull();
    const invalid = JSON.parse(templateConfig(INDUSTRY_TEMPLATES[0]));
    invalid.suggestedServices = ['not-a-real-service'];
    expect(validateIndustryTemplateConfig(invalid)).toMatch(/service slug/i);
  });

  it('ranks a selected industry first and explains every non-zero factor', () => {
    const input: RecommendationInput = {
      industrySlug: 'healthcare', businessStage: 'established', goals: ['Improve patient appointments'],
      currentServices: [], challenges: ['healthcare compliance'],
    };
    const results = recommendIndustryTemplates(INDUSTRY_TEMPLATES, input);
    expect(results[0].template.slug).toBe('healthcare');
    expect(results[0].score).toBeGreaterThanOrEqual(60);
    expect(results[0].rationale.join(' ')).toMatch(/selected industry/i);
    expect(results[0].rationale.join(' ')).toMatch(/healthcare/i);
    expect(results.every(({ score, rationale }) => score === 0 || rationale.length > 0)).toBe(true);
  });

  it('is deterministic, bounded, and gives matching evidence more weight', () => {
    const base: RecommendationInput = { industrySlug: 'retail', businessStage: 'growing', goals: [], currentServices: [], challenges: [] };
    const precise: RecommendationInput = { ...base, goals: ['Improve retail product discovery and loyalty'] };
    const first = recommendIndustryTemplates(INDUSTRY_TEMPLATES, precise);
    const second = recommendIndustryTemplates(INDUSTRY_TEMPLATES, precise);
    expect(first).toEqual(second);
    expect(first[0].template.slug).toBe('retail');
    expect(first[0].score).toBeGreaterThan(recommendIndustryTemplates(INDUSTRY_TEMPLATES, base)[0].score);
    expect(first.every((item) => item.score >= 0 && item.score <= 100)).toBe(true);
  });
});
