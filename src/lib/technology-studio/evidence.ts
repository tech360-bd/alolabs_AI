/** Redact common credential shapes before command output becomes evidence. */
export function sanitizeStudioOutput(value: string): string {
  return value
    .replace(/\bauthorization\b(\s*[:=]\s*)(?:Bearer\s+)?[^\s"'`,;]+/gi, (_match, separator: string) => `authorization${separator}[REDACTED]`)
    .replace(
      /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password)\b(\s*[:=]\s*)(["']?)[^\s"'`,;]+/gi,
      (_match, label: string, separator: string) => `${label}${separator}[REDACTED]`,
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]');
}
