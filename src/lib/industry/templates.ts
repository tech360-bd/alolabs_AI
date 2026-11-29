import { z } from 'zod';
import { SERVICE_CATALOGUE } from '@/lib/client-services/catalogue';

export const IndustryTemplateConfigSchema = z.object({
  keywords: z.array(z.string().trim().min(2).max(60)).min(1).max(40),
  suggestedServices: z.array(z.string().trim().min(2).max(80)).min(1).max(20),
  onboardingQuestions: z.array(z.string().trim().min(5).max(300)).min(1).max(20),
  workflow: z.array(z.string().trim().min(3).max(300)).min(1).max(30),
  kpis: z.array(z.string().trim().min(2).max(80)).min(1).max(30),
}).strict();

export function validateIndustryTemplateConfig(value: unknown): string | null {
  const parsed = IndustryTemplateConfigSchema.safeParse(value);
  if (!parsed.success) return 'Template config must include bounded keywords, existing service slugs, onboarding questions, workflow steps and KPIs.';
  const availableServices = new Set(SERVICE_CATALOGUE.map((service) => service.slug));
  if (parsed.data.suggestedServices.some((slug) => !availableServices.has(slug))) return 'Template config contains a service slug that is not in the client service catalog.';
  return null;
}

export interface IndustryTemplateSeed {
  slug: string;
  name: string;
  segment: string;
  summary: string;
  keywords: string[];
  suggestedServices: string[];
  onboardingQuestions: string[];
  workflow: string[];
  kpis: string[];
}

const rows: Array<[string, string, string, string, string]> = [
  ['accounting-finance','Accounting & Finance','professional-services','Bookkeeping, tax preparation and advisory growth.','bookkeeping,tax,compliance,finance'],
  ['automotive','Automotive','retail','Vehicle sales, service operations and local demand generation.','vehicle,dealership,service,local'],
  ['beauty-wellness','Beauty & Wellness','health-wellness','Bookings, retention and local reputation for wellness businesses.','beauty,wellness,booking,retention'],
  ['construction','Construction','home-services','Quote capture, project trust and local lead generation.','construction,contractor,project,quote'],
  ['consulting','Consulting','professional-services','Expertise-led positioning, qualified leads and client delivery.','consulting,expertise,lead,client'],
  ['ecommerce','E-commerce','retail','Commerce conversion, catalog quality and repeat purchase.','ecommerce,commerce,store,conversion'],
  ['education','Education','education','Enrollment, learner engagement and trusted educational content.','education,enrollment,student,learning'],
  ['entertainment','Entertainment & Media','media','Audience growth, content distribution and sponsorship readiness.','entertainment,media,audience,content'],
  ['environmental-services','Environmental Services','professional-services','Credible impact communication and recurring service acquisition.','environment,impact,sustainability,service'],
  ['event-planning','Events & Experiences','events','Event discovery, registration and attendee communication.','event,registration,attendee,community'],
  ['fashion-apparel','Fashion & Apparel','retail','Brand storytelling, product discovery and seasonal commerce.','fashion,apparel,brand,product'],
  ['food-beverage','Food & Beverage','food-hospitality','Local discovery, menu demand and repeat customer relationships.','food,restaurant,menu,local'],
  ['government-public-sector','Government & Public Sector','public-sector','Accessible public information, service discovery and engagement.','government,public,accessibility,community'],
  ['healthcare','Healthcare','health-wellness','Patient education, appointment access and compliant communications.','healthcare,patient,appointment,compliance'],
  ['hospitality','Hospitality & Travel','food-hospitality','Direct bookings, guest experience and destination visibility.','hospitality,travel,booking,guest'],
  ['human-resources','Human Resources & Recruiting','professional-services','Employer brand, candidate pipeline and hiring workflow.','recruiting,candidate,employer,hiring'],
  ['insurance','Insurance','financial-services','Trust-building education, quote journeys and renewal retention.','insurance,trust,quote,renewal'],
  ['interior-design','Interior Design','home-services','Portfolio discovery, consultation bookings and project storytelling.','interior,design,portfolio,consultation'],
  ['legal-services','Legal Services','professional-services','Practice-area visibility, qualified consultations and client education.','legal,law,consultation,compliance'],
  ['logistics','Logistics & Supply Chain','industrial','Capability marketing, pipeline development and customer visibility.','logistics,supply-chain,industrial,pipeline'],
  ['manufacturing','Manufacturing','industrial','B2B product discovery, distributor enablement and lead qualification.','manufacturing,b2b,product,distributor'],
  ['nonprofit','Nonprofit & Charity','nonprofit','Mission storytelling, donor relationships and volunteer acquisition.','nonprofit,donor,volunteer,mission'],
  ['professional-services','Professional Services','professional-services','Authority building, lead qualification and reliable client onboarding.','professional,expertise,lead,onboarding'],
  ['property-real-estate','Real Estate & Property','property','Listing discovery, buyer nurture and neighborhood authority.','real-estate,property,listing,buyer'],
  ['renewable-energy','Renewable Energy','industrial','Educate buyers, qualify projects and explain measurable impact.','energy,renewable,solar,impact'],
  ['retail','Retail','retail','Local and online product discovery with loyalty-led retention.','retail,store,product,loyalty'],
  ['security','Security Services','professional-services','Trust-led service education, quote intake and account retention.','security,safety,quote,trust'],
  ['software-saas','Software & SaaS','technology','Product-led acquisition, activation and expansion revenue.','software,saas,product,activation'],
  ['sports-fitness','Sports & Fitness','health-wellness','Membership acquisition, class bookings and community retention.','fitness,sports,membership,booking'],
  ['telecommunications','Telecommunications','technology','Plan discovery, customer education and service adoption.','telecom,connectivity,plans,adoption'],
  ['transportation','Transportation','industrial','Service coverage visibility, quote demand and customer updates.','transportation,mobility,quote,service'],
  ['wedding-services','Wedding Services','events','Portfolio-led discovery, consultation conversion and planning support.','wedding,events,portfolio,consultation'],
  ['agriculture','Agriculture & Agribusiness','industrial','Seasonal demand, partner reach and practical customer education.','agriculture,farming,seasonal,partners'],
  ['architecture','Architecture','professional-services','Project portfolio discovery, authority and qualified consultations.','architecture,design,portfolio,consultation'],
  ['cybersecurity','Cybersecurity','technology','Risk education, qualified B2B pipeline and trust signals.','cybersecurity,risk,b2b,trust'],
  ['home-services','Home Services','home-services','Local service discovery, quote capture and review-led trust.','home,repair,local,quote'],
  ['it-managed-services','IT & Managed Services','technology','Service clarity, lead qualification and recurring account growth.','it,managed-services,technology,recurring'],
  ['medical-devices','Medical Devices','health-wellness','Evidence-led product education, compliant demand and partner support.','medical,devices,healthcare,compliance'],
  ['personal-finance','Personal Finance','financial-services','Financial education, trust-led acquisition and client retention.','finance,financial,education,trust'],
  ['travel-tourism','Travel & Tourism','food-hospitality','Destination storytelling, itinerary demand and direct booking growth.','travel,tourism,destination,booking'],
];

const commonQuestions = ['What is your primary growth goal for the next 90 days?', 'Which customer segment and geographic market do you serve?', 'Which channels, systems or providers are already authorized and in use?'];
const commonWorkflow = ['Define target audience and baseline', 'Prioritize one measurable acquisition or retention journey', 'Create and review approved assets', 'Launch only through authorized channels', 'Measure results and iterate with owner approval'];
const servicesBySegment: Record<string, string[]> = {
  'professional-services': ['digital-strategy-consulting', 'website-design-development', 'lead-engine'],
  retail: ['ecommerce-growth', 'digital-advertising', 'email-marketing'],
  technology: ['custom-software-integrations', 'ai-search-visibility', 'analytics-revenue-intelligence'],
  'health-wellness': ['website-design-development', 'local-business-marketing', 'knowledge-content-media'],
  'food-hospitality': ['local-business-marketing', 'social-studio', 'email-marketing'],
  industrial: ['digital-strategy-consulting', 'website-design-development', 'video-studio'],
  events: ['social-studio', 'webinars-events-community', 'video-studio'],
  education: ['knowledge-content-media', 'webinars-events-community', 'digital-advertising'],
  'public-sector': ['digital-strategy-consulting', 'knowledge-content-media', 'website-design-development'],
  'financial-services': ['knowledge-content-media', 'website-design-development', 'lead-engine'],
  property: ['local-business-marketing', 'photography-digital-image', 'digital-advertising'],
  nonprofit: ['social-studio', 'knowledge-content-media', 'public-relations-reputation'],
  'home-services': ['local-business-marketing', 'website-design-development', 'lead-engine'],
};

export const INDUSTRY_TEMPLATES: IndustryTemplateSeed[] = rows.map(([slug, name, segment, summary, rawKeywords]) => {
  const keywords = rawKeywords.split(',');
  return {
    slug, name, segment, summary, keywords,
    suggestedServices: servicesBySegment[segment] ?? servicesBySegment['professional-services'],
    onboardingQuestions: commonQuestions,
    workflow: commonWorkflow,
    kpis: ['qualified_leads', 'conversion_rate', 'customer_retention'],
  };
});

export function templateConfig(template: IndustryTemplateSeed): string {
  return JSON.stringify({
    keywords: template.keywords,
    suggestedServices: template.suggestedServices,
    onboardingQuestions: template.onboardingQuestions,
    workflow: template.workflow,
    kpis: template.kpis,
  });
}

export interface RecommendationInput {
  industrySlug: string;
  businessStage: string;
  goals: string[];
  currentServices: string[];
  challenges: string[];
}

export interface ScoredTemplate {
  template: IndustryTemplateSeed;
  score: number;
  rationale: string[];
}

/** Transparent deterministic matching: every point is attributable to input evidence. */
export function recommendIndustryTemplates(templates: IndustryTemplateSeed[], input: RecommendationInput): ScoredTemplate[] {
  const signals = [...input.goals, ...input.challenges].map((s) => s.toLowerCase());
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return templates.map((template) => {
    let score = 0;
    const rationale: string[] = [];
    if (template.slug === input.industrySlug) {
      score += 60;
      rationale.push(`Matches selected industry: ${template.name}.`);
    }
    const keywordMatches = template.keywords.filter((keyword) => signals.some((signal) => normalize(signal).includes(normalize(keyword)) || normalize(keyword).includes(normalize(signal))));
    if (keywordMatches.length) {
      const points = Math.min(30, keywordMatches.length * 10);
      score += points;
      rationale.push(`Your stated goals or challenges mention ${keywordMatches.join(', ')} (+${points}).`);
    }
    if (input.businessStage === 'starting' && ['website-design-development', 'digital-strategy-consulting'].some((s) => template.suggestedServices.includes(s))) {
      score += 5;
      rationale.push('Includes foundational services suited to an early-stage business (+5).');
    }
    const overlaps = template.suggestedServices.filter((service) => input.currentServices.includes(service));
    if (overlaps.length) rationale.push(`Builds on services you already use: ${overlaps.join(', ')}.`);
    if (!rationale.length) rationale.push(`Relevant ${template.segment.replaceAll('-', ' ')} playbook; refine with your stated goals.`);
    return { template, score: Math.min(score, 100), rationale };
  }).sort((a, b) => b.score - a.score || a.template.name.localeCompare(b.template.name));
}
