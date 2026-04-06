/**
 * LLM Router — routes requests to the right brain
 * 
 * Architecture:
 * - Architect → pi.dev harness handles this (we just format messages)
 * - Builder (MiniMax M2.7) → direct API via minimax-client.ts
 * - Sentinel (qwen2.5-coder:14b) → Ollama local
 * - Embeddings (nomic-embed-text) → Ollama local
 * 
 * The pi harness is the architect client. We don't call it directly.
 * This router only manages MiniMax and Ollama calls for the multi-brain system.
 */

import { MiniMaxClient, type ChatMessage } from './minimax-client.js';
import { OllamaClient, type OllamaMessage } from './ollama-client.js';

export type BrainRole = 'architect' | 'builder' | 'critic' | 'sentinel' | 'librarian';

export interface LLMRequest {
  role: BrainRole;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  thinkingBudget?: number;
}

export interface LLMResponse {
  content: string;
  role: BrainRole;
  tokensUsed?: number;
  latencyMs: number;
}

export class LLMRouter {
  private minimax: MiniMaxClient;
  private ollama: OllamaClient;

  constructor() {
    this.minimax = new MiniMaxClient();
    this.ollama = new OllamaClient();
  }

  /**
   * Route a request to the appropriate brain.
   * 
   * architect → NOT routed here. Pi harness handles the architect.
   * builder → MiniMax M2.7 (fast code gen, routine tasks)
   * critic → MiniMax M2.7 with low temperature (code review)
   * sentinel → Ollama qwen2.5-coder:14b (risk/hallucination check)
   * librarian → Ollama for embedding-based retrieval (not chat)
   */
  async route(request: LLMRequest): Promise<LLMResponse> {
    const start = Date.now();

    switch (request.role) {
      case 'architect':
        // Architect = Architect via pi harness. 
        // This should be called through pi's native message system, not here.
        // If someone calls this, we fall back to MiniMax with high thinking budget.
        console.warn('[LLMRouter] architect should use pi harness, falling back to MiniMax');
        return this.routeToMiniMax(request, start);

      case 'builder':
        return this.routeToMiniMax(request, start);

      case 'critic':
        // Critic uses MiniMax at low temperature for precise review
        return this.routeToMiniMax({
          ...request,
          temperature: request.temperature ?? 0.2,
          thinkingBudget: request.thinkingBudget ?? 4096,
        }, start);

      case 'sentinel':
        return this.routeToOllama(request, start);

      case 'librarian':
        // Librarian typically uses embeddings, not chat.
        // If chat is needed, use Ollama.
        return this.routeToOllama(request, start);

      default:
        throw new Error(`Unknown brain role: ${request.role}`);
    }
  }

  private async routeToMiniMax(request: LLMRequest, start: number): Promise<LLMResponse> {
    const content = await this.minimax.chat(request.messages, {
      maxTokens: request.maxTokens ?? 8192,
      temperature: request.temperature ?? 0.7,
      thinkingBudget: request.thinkingBudget,
    });

    return {
      content,
      role: request.role,
      latencyMs: Date.now() - start,
    };
  }

  private async routeToOllama(request: LLMRequest, start: number): Promise<LLMResponse> {
    const content = await this.ollama.chat(
      request.messages as OllamaMessage[],
      {
        temperature: request.temperature ?? 0.3,
        maxTokens: request.maxTokens ?? 4096,
      }
    );

    return {
      content,
      role: request.role,
      latencyMs: Date.now() - start,
    };
  }

  /**
   * Quick builder call (convenience)
   */
  async build(system: string, prompt: string, opts?: Partial<LLMRequest>): Promise<string> {
    const result = await this.route({
      role: 'builder',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
      ...opts,
    });
    return result.content;
  }

  /**
   * Quick sentinel check (convenience)
   */
  async sentinel(prompt: string): Promise<string> {
    const result = await this.route({
      role: 'sentinel',
      messages: [
        { role: 'system', content: 'You are a code quality sentinel. Be critical and precise. Output JSON when asked.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.1,
    });
    return result.content;
  }

  /**
   * Get embeddings (routes to Ollama)
   */
  async embed(text: string): Promise<number[]> {
    return this.ollama.embed(text);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return this.ollama.embedBatch(texts);
  }
}

// Singleton
let _router: LLMRouter | null = null;
export function getRouter(): LLMRouter {
  if (!_router) _router = new LLMRouter();
  return _router;
}
