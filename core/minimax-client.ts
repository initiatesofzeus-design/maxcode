/**
 * MiniMax M2.7 Client — TypeScript port from researchagent/minimax_client.py
 * Direct API: /text/chatcompletion_v2
 * Handles: 520 errors, rate limits, retries with exponential backoff
 */

import { config } from './config.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface MiniMaxOptions {
  maxTokens?: number;
  temperature?: number;
  thinkingBudget?: number;
}

export interface MiniMaxStats {
  totalTokens: number;
  requestCount: number;
}

export class MiniMaxClient {
  private apiKey: string;
  private baseUrl = 'https://api.minimax.io/v1';
  private model = 'minimax-m2.7';
  private maxAttempts = 8;
  private baseWait = 30_000; // 30s
  private stats: MiniMaxStats = { totalTokens: 0, requestCount: 0 };

  constructor(apiKey?: string) {
    this.apiKey = apiKey || config.minimaxApiKey;
    if (!this.apiKey) throw new Error('MINIMAX_API_KEY not set');
  }

  async chat(
    messages: ChatMessage[],
    opts: MiniMaxOptions = {}
  ): Promise<string> {
    const { maxTokens = 8192, temperature = 0.7, thinkingBudget } = opts;

    const payload: Record<string, unknown> = {
      model: this.model,
      messages,
      max_tokens: maxTokens,
      temperature,
    };

    if (thinkingBudget && thinkingBudget > 0) {
      payload.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
    }

    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      this.stats.requestCount++;
      const wait = this.baseWait * Math.pow(2, Math.max(0, attempt - 1));

      try {
        const response = await fetch(`${this.baseUrl}/text/chatcompletion_v2`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(300_000), // 5 min timeout
        });

        // HTTP-level errors → retry
        if ([500, 502, 503, 504].includes(response.status)) {
          console.log(`[MiniMax] HTTP ${response.status}, attempt ${attempt + 1}/${this.maxAttempts}. Waiting ${wait / 1000}s...`);
          await sleep(wait);
          continue;
        }

        if (response.status !== 200) {
          console.log(`[MiniMax] HTTP ${response.status}, attempt ${attempt + 1}/${this.maxAttempts}. Waiting ${wait / 1000}s...`);
          await sleep(wait);
          continue;
        }

        const result = await response.json() as Record<string, any>;

        // Track tokens
        const usage = result.usage ?? {};
        this.stats.totalTokens += usage.total_tokens ?? 0;

        // Check MiniMax internal API errors
        const baseResp = result.base_resp ?? {};
        const statusCode = baseResp.status_code ?? 0;
        const statusMsg = baseResp.status_msg ?? '';

        if (statusCode !== 0) {
          const is520 = statusCode === 1000 && String(statusMsg).includes('520');
          const isRateLimit = statusCode === 1005;
          const isServerError = [1000, 1001, 1002, 1003].includes(statusCode);

          if (is520 || isRateLimit || isServerError) {
            console.log(`[MiniMax] API error ${statusCode} (${statusMsg}), attempt ${attempt + 1}/${this.maxAttempts}. Waiting ${wait / 1000}s...`);
            await sleep(wait);
            continue;
          }
          throw new Error(`MiniMax API error ${statusCode}: ${statusMsg}`);
        }

        // Extract content
        const choices = result.choices ?? [];
        if (choices.length > 0) {
          const msg = choices[0].message ?? {};
          const content = msg.content || msg.reasoning_content || '';
          if (content) return content;
        }

        // Empty response → retry
        console.log(`[MiniMax] Empty response, attempt ${attempt + 1}/${this.maxAttempts}. Waiting ${wait / 1000}s...`);
        await sleep(wait);
        continue;

      } catch (err) {
        lastError = err as Error;
        if (lastError.name === 'TimeoutError' || lastError.name === 'AbortError' ||
            lastError.message.includes('fetch failed')) {
          console.log(`[MiniMax] Network error (${lastError.name}), attempt ${attempt + 1}/${this.maxAttempts}. Waiting ${wait / 1000}s...`);
          await sleep(wait);
          continue;
        }
        throw err; // Non-retryable
      }
    }

    throw new Error(`MiniMax failed after ${this.maxAttempts} attempts. Last error: ${lastError?.message}`);
  }

  getStats(): MiniMaxStats {
    return { ...this.stats };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
