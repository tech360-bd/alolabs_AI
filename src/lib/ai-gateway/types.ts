/**
 * AI Gateway Type Definitions
 * ALO Labs AIOS — Unified types for the AI Gateway layer.
 */

import type { AIToolCall } from '@/lib/ai-router/types';
import type { ModelRoutingProfile } from '@/lib/multi-tenant-ai/policy';

export interface AIGatewayRequest {
  messages: Array<{
    role: string;
    content: string;
    name?: string;
    toolCallId?: string;
    toolCalls?: AIToolCall[];
    imageUrls?: string[];
  }>;
  model?: string;
  agentId?: string;
  departmentId?: string;
  companyId?: string;
  userId?: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  /** Runtime cancellation signal; never serialized to an upstream provider. */
  signal?: AbortSignal;
  tools?: unknown[];
  taskType?: 'fast' | 'balanced' | 'reasoning' | 'coding' | 'vision';
  routingProfile?: ModelRoutingProfile;
  priority?: 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
  metadata?: Record<string, unknown>;
}

export interface AIGatewayResponse {
  id: string;
  content: string;
  model: string;
  provider: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  finishReason: string;
  toolCalls?: AIToolCall[];
  latencyMs: number;
  costUsd: number | null;
  routedBy: string;
  fallbackUsed: boolean;
  originalModel?: string;
}

export interface AIGatewayRouteResult {
  provider: string;
  model: string;
  reason: string;
  estimatedLatencyMs?: number;
  estimatedCostPerMillion?: number;
}

export interface AIGatewayBatchRequest {
  requests: AIGatewayRequest[];
}

export interface AIGatewayParallelRequest {
  requests: AIGatewayRequest[];
  aggregationStrategy?: 'first' | 'voting' | 'consensus' | 'all';
}

/** Internal structured error returned to clients. */
export interface AIGatewayError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** Standard API envelope. */
export interface AIGatewayAPIResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: AIGatewayError;
  timestamp: string;
  requestId: string;
}
