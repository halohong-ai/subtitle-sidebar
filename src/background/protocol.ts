import type { ChatMessage } from '../core/ai';

export const AI_NS = 'subtitle-sidebar-ai';

/** 用户在设置页填写的 AI 接口（OpenAI 兼容的 /chat/completions） */
export interface AiConfig {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export type AiRequest =
  | { type: 'ping' }
  | { type: 'status' }
  | { type: 'openOptions' }
  | { type: 'chat'; messages: ChatMessage[]; json: boolean; cfg?: AiConfig };

export interface AiResponse {
  ok: boolean;
  error?: string;
  content?: string;
  configured?: boolean;
  model?: string;
}
