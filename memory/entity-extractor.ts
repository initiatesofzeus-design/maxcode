/**
 * Entity Extractor — LLM-powered fact extraction
 * 
 * From Mem0: "Instead of just storing raw text chunks, use an LLM to extract
 * entities and facts from a conversation."
 * 
 * Uses qwen2.5-coder:14b via Ollama to extract structured triples.
 */

import { OllamaClient } from '../core/ollama-client.js';
import type { EntityFact } from './types.js';

const EXTRACTION_PROMPT = `You are a fact extraction engine. Given text, extract structured facts as JSON.

Rules:
- Extract ONLY concrete, factual statements (not opinions or speculation)
- Each fact is a triple: {subject, predicate, object}
- Add a confidence score (0.0-1.0) based on how explicit the statement is
- Set validAt to the current timestamp
- Return a JSON array, nothing else
- If no facts can be extracted, return []

Examples:
Input: "I switched from Python to TypeScript last month for the backend"
Output: [{"subject":"user","predicate":"uses","object":"TypeScript for backend","confidence":0.95},{"subject":"user","predicate":"previously_used","object":"Python for backend","confidence":0.85}]

Input: "The server runs on port 3000 with Redis caching"
Output: [{"subject":"server","predicate":"runs_on_port","object":"3000","confidence":0.95},{"subject":"server","predicate":"uses","object":"Redis caching","confidence":0.9}]

Extract facts from the following text:`;

export class EntityExtractor {
  private ollama: OllamaClient;

  constructor(ollama?: OllamaClient) {
    this.ollama = ollama || new OllamaClient();
  }

  /**
   * Extract structured facts from raw text
   */
  async extract(text: string, source?: string): Promise<EntityFact[]> {
    if (!text.trim()) return [];

    const response = await this.ollama.chat(
      [
        { role: 'system', content: EXTRACTION_PROMPT },
        { role: 'user', content: text },
      ],
      { temperature: 0.1, maxTokens: 2048 }
    );

    const facts = this.parseResponse(response);
    const now = new Date().toISOString();

    return facts.map(f => ({
      subject: f.subject || 'unknown',
      predicate: f.predicate || 'relates_to',
      object: f.object || 'unknown',
      confidence: Math.max(0, Math.min(1, f.confidence ?? 0.5)),
      validAt: now,
      source: source || 'conversation',
    }));
  }

  /**
   * Extract facts from a conversation (multiple messages)
   */
  async extractFromConversation(
    messages: Array<{ role: string; content: string }>,
    source?: string
  ): Promise<EntityFact[]> {
    const combined = messages
      .map(m => `${m.role}: ${m.content}`)
      .join('\n');

    return this.extract(combined, source);
  }

  /**
   * Parse LLM response into EntityFact array
   */
  private parseResponse(response: string): Partial<EntityFact>[] {
    try {
      // Try to find JSON array in response
      const jsonMatch = response.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Try line-by-line JSON objects
      try {
        const lines = response.split('\n').filter(l => l.trim().startsWith('{'));
        return lines.map(l => JSON.parse(l));
      } catch {
        // Give up
      }
    }
    return [];
  }
}
