/**
 * Ollama Client — local LLM + embeddings via 3090
 * Used for: sentinel model (qwen2.5-coder:14b), embeddings (nomic-embed-text)
 */

import { config } from './config.js';

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export class OllamaClient {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || config.ollamaUrl;
  }

  /**
   * Chat completion via Ollama
   */
  async chat(
    messages: OllamaMessage[],
    opts: OllamaChatOptions = {}
  ): Promise<string> {
    const model = opts.model || config.sentinelModel;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        options: {
          temperature: opts.temperature ?? 0.3,
          num_predict: opts.maxTokens ?? 4096,
        },
      }),
      signal: AbortSignal.timeout(300_000),
    });

    if (!response.ok) {
      throw new Error(`Ollama error: ${response.status} ${await response.text()}`);
    }

    const result = await response.json() as Record<string, any>;
    return result.message?.content ?? '';
  }

  /**
   * Generate embeddings via Ollama (nomic-embed-text on 3090)
   */
  async embed(text: string, model?: string): Promise<number[]> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || config.embeddingModel,
        input: text,
      }),
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      throw new Error(`Ollama embed error: ${response.status} ${await response.text()}`);
    }

    const result = await response.json() as Record<string, any>;
    // Ollama /api/embed returns { embeddings: [[...]] }
    return result.embeddings?.[0] ?? [];
  }

  /**
   * Batch embed multiple texts
   */
  async embedBatch(texts: string[], model?: string): Promise<number[][]> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || config.embeddingModel,
        input: texts,
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!response.ok) {
      throw new Error(`Ollama embed batch error: ${response.status} ${await response.text()}`);
    }

    const result = await response.json() as Record<string, any>;
    return result.embeddings ?? [];
  }

  /**
   * Check if a model is available
   */
  async isModelAvailable(model: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: model }),
        signal: AbortSignal.timeout(5_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
