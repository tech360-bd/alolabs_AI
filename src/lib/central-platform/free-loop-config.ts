export interface FreeProviderLoopItem {
  id: string;
  providerKind: string;
  modelHint: string;
  priority: number;
  freeOnly: boolean;
  cooldownMsOn429: number;
}

/**
 * Ordered free-first loop:
 * 1) Local Ollama & lightweight local models (zero quota, $0 spend)
 * 2) Free-tier external providers (auto-rotated on 429 / quota exhaustion)
 */
export const DEFAULT_FREE_PROVIDER_LOOP: FreeProviderLoopItem[] = [
  {
    id: 'ollama-local',
    providerKind: 'ollama',
    modelHint: 'qwen3:8b',
    priority: 1,
    freeOnly: true,
    cooldownMsOn429: 15_000,
  },
  {
    id: 'ollama-fast',
    providerKind: 'ollama',
    modelHint: 'llama3.2:1b',
    priority: 2,
    freeOnly: true,
    cooldownMsOn429: 15_000,
  },
  {
    id: 'gemma-free',
    providerKind: 'gemma',
    modelHint: 'gemma-4',
    priority: 3,
    freeOnly: true,
    cooldownMsOn429: 60_000,
  },
  {
    id: 'groq-free',
    providerKind: 'groq',
    modelHint: 'llama-3.1-8b-instant',
    priority: 4,
    freeOnly: true,
    cooldownMsOn429: 60_000,
  },
  {
    id: 'openrouter-free',
    providerKind: 'openrouter-free',
    modelHint: 'openrouter/free',
    priority: 5,
    freeOnly: true,
    cooldownMsOn429: 120_000,
  },
];

export function getFreeProviderLoop(): FreeProviderLoopItem[] {
  return [...DEFAULT_FREE_PROVIDER_LOOP].sort((a, b) => a.priority - b.priority);
}
