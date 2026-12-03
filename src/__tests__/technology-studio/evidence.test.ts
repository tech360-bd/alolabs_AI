// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { sanitizeStudioOutput } from '@/lib/technology-studio/evidence';

describe('Technology Innovation Studio evidence redaction', () => {
  it('redacts common credential assignments and bearer tokens', () => {
    const input = 'API_KEY=super-secret password: hunter2 Authorization: Bearer abc.def.token';
    const output = sanitizeStudioOutput(input);
    expect(output).not.toContain('super-secret');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('abc.def.token');
    expect(output.match(/\[REDACTED\]/g)).toHaveLength(3);
  });

  it('redacts recognizable provider tokens', () => {
    const input = 'sk-12345678901234567890 ghp_123456789012345678901234567890 AKIA1234567890ABCDEF';
    const output = sanitizeStudioOutput(input);
    expect(output).toBe('[REDACTED] [REDACTED] [REDACTED]');
  });
});
