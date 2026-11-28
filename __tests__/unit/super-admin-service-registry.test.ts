// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  SERVICE_ENTRY_CATEGORIES,
  SERVICE_ENTRY_KINDS,
  SERVICE_LICENSE_CLASSES,
  SERVICE_STRATEGIES,
  SLUG_PATTERN,
  isSuperAdminRole,
  validateServiceBaseUrl,
  validateServiceEntry,
} from '@/lib/super-admin/service-registry';

/**
 * Pure, fail-closed validation contract of the super-admin "add anything"
 * registry. No DB, no network: these are the rules that must hold before any
 * row can exist.
 */

const VALID_BASE = {
  slug: 'my-selfhosted-im',
  displayName: 'My self-hosted IM',
  category: 'messaging',
  kind: 'self-hosted-stack',
  baseUrl: 'http://litellm:4000',
  licenseSpdx: 'Apache-2.0',
  licenseClass: 'permissive',
  strategy: 'REUSE',
};

describe('super-admin service registry validation', () => {
  it('accepts a fully valid permissive entry', () => {
    const res = validateServiceEntry(VALID_BASE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.status).toBe('pending');
      expect(res.value.baseUrl).toBe('http://litellm:4000');
    }
  });

  it('rejects strategy AVOID outright (fail-closed)', () => {
    const res = validateServiceEntry({ ...VALID_BASE, strategy: 'AVOID' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join(' ')).toMatch(/AVOID is rejected/);
  });

  it('forbids REUSE for strong copyleft / source-available / proprietary licenses', () => {
    for (const licenseClass of [
      'strong-copyleft-network',
      'strong-copyleft-process',
      'source-available',
      'custom-model-license',
      'proprietary',
    ]) {
      const res = validateServiceEntry({ ...VALID_BASE, licenseClass, licenseSpdx: 'AGPL-3.0' });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.errors.join(' ')).toMatch(/REUSE is not allowed/);
    }
  });

  it('accepts API_INTEGRATE for strong network copyleft (separately hosted instance)', () => {
    const res = validateServiceEntry({
      ...VALID_BASE,
      licenseClass: 'strong-copyleft-network',
      licenseSpdx: 'AGPL-3.0',
      strategy: 'API_INTEGRATE',
    });
    expect(res.ok).toBe(true);
  });

  it('rejects invalid slugs', () => {
    expect(SLUG_PATTERN.test('Bad-Slug')).toBe(false);
    expect(SLUG_PATTERN.test('-leading')).toBe(false);
    expect(SLUG_PATTERN.test('ab')).toBe(false);
    expect(SLUG_PATTERN.test('ok-slug_1')).toBe(true);
    const res = validateServiceEntry({ ...VALID_BASE, slug: 'ab' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join(' ')).toMatch(/slug/);
  });

  it('rejects unknown category / kind / licenseClass / strategy values', () => {
    const res = validateServiceEntry({
      ...VALID_BASE,
      category: 'not-a-category',
      kind: 'not-a-kind',
      licenseClass: 'not-a-license',
      strategy: 'not-a-strategy',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors).toHaveLength(4);
  });

  it('rejects non-http(s) and malformed base URLs', () => {
    expect(validateServiceBaseUrl('ftp://x.example.com').ok).toBe(false);
    expect(validateServiceBaseUrl('not a url').ok).toBe(false);
    expect(validateServiceBaseUrl('https://selfhosted.example.com').ok).toBe(true);
    expect(validateServiceBaseUrl('http://internal-service:8080').ok).toBe(true);
    expect(validateServiceBaseUrl('').ok).toBe(true); // optional
  });

  it('refuses raw secrets in credentialRef (reference only)', () => {
    const res = validateServiceEntry({ ...VALID_BASE, credentialRef: 'sk-live-abcdef0123456789' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join(' ')).toMatch(/never a raw secret/);
  });

  it('accepts a clean credentialRef and rejects invalid metadata JSON', () => {
    const ok = validateServiceEntry({ ...VALID_BASE, credentialRef: 'secret-manager:my-im-key' });
    expect(ok.ok).toBe(true);
    const bad = validateServiceEntry({ ...VALID_BASE, metadataJson: '[1,2,3]' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(' ')).toMatch(/JSON object/);
    const worse = validateServiceEntry({ ...VALID_BASE, metadataJson: '{not json' });
    expect(worse.ok).toBe(false);
  });

  it('exposes the taxonomy constants the UI and API share', () => {
    expect(SERVICE_ENTRY_CATEGORIES.length).toBeGreaterThanOrEqual(16);
    expect(SERVICE_ENTRY_KINDS).toContain('self-hosted-stack');
    expect(SERVICE_LICENSE_CLASSES).toContain('permissive');
    expect(SERVICE_STRATEGIES).toContain('API_INTEGRATE');
    expect(isSuperAdminRole('super_admin')).toBe(true);
    expect(isSuperAdminRole('platform_super_admin')).toBe(true);
    expect(isSuperAdminRole('viewer')).toBe(false);
    expect(isSuperAdminRole('admin')).toBe(false);
  });
});
