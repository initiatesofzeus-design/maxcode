/**
 * Reflection Engine — The "Dreaming" phase
 * 
 * From Hindsight: "The agent periodically reviews its own past interactions
 * to update its beliefs or preferences, effectively learning from mistakes."
 * 
 * Runs async, NOT during conversation. Consolidates raw memories into insights.
 */

import { OllamaClient } from '../core/ollama-client.js';
import type { MemoryEntry, InsightEntry } from './types.js';
import { randomUUID } from 'crypto';

const REFLECTION_PROMPT = `You are a memory consolidation engine. Review these recent memories and produce insights.

For each insight, provide:
1. "pattern" - A short label for the pattern you found
2. "summary" - A 1-2 sentence insight derived from the memories  
3. "supportingIds" - Array of memory IDs that support this insight
4. "importance" - Score 0.0-1.0 (how useful is this for future tasks?)
5. "contradictions" - Any conflicting information found (empty array if none)
6. "promotions" - Memory IDs that should be promoted to long-term storage

Return a JSON object with:
{
  "insights": [...],
  "contradictions": [...],
  "promotions": [...]
}

Recent memories to analyze:`;

export class ReflectionEngine {
  private ollama: OllamaClient;

  constructor(ollama?: OllamaClient) {
    this.ollama = ollama || new OllamaClient();
  }

  /**
   * Reflect on recent memories and produce consolidated insights
   */
  async reflect(recentMemories: MemoryEntry[]): Promise<{
    insights: InsightEntry[];
    contradictions: string[];
    promotions: string[];
  }> {
    if (recentMemories.length === 0) {
      return { insights: [], contradictions: [], promotions: [] };
    }

    // Format memories for the LLM
    const memorySummary = recentMemories
      .map(m => `[${m.id}] (${m.type}, importance=${m.importance.toFixed(2)}) ${m.text}`)
      .join('\n');

    const response = await this.ollama.chat(
      [
        { role: 'system', content: REFLECTION_PROMPT },
        { role: 'user', content: memorySummary },
      ],
      { temperature: 0.3, maxTokens: 4096 }
    );

    return this.parseReflection(response, recentMemories);
  }

  /**
   * Quick reflection — just identify the most important takeaway
   */
  async quickReflect(text: string): Promise<string> {
    const response = await this.ollama.chat(
      [
        {
          role: 'system',
          content: 'Summarize the key takeaway from this interaction in one sentence. Be specific and actionable.',
        },
        { role: 'user', content: text },
      ],
      { temperature: 0.2, maxTokens: 256 }
    );

    return response.trim();
  }

  /**
   * Deep reflection — run overnight consolidation
   * Groups memories by topic, finds cross-cutting patterns
   */
  async deepReflect(allMemories: MemoryEntry[]): Promise<InsightEntry[]> {
    // Group by type
    const groups = new Map<string, MemoryEntry[]>();
    for (const m of allMemories) {
      const group = groups.get(m.type) || [];
      group.push(m);
      groups.set(m.type, group);
    }

    const allInsights: InsightEntry[] = [];

    // Reflect on each group
    for (const [type, memories] of groups) {
      if (memories.length < 2) continue; // need at least 2 to find patterns

      // Take most recent 20 per group
      const recent = memories
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 20);

      const result = await this.reflect(recent);
      allInsights.push(...result.insights);
    }

    return allInsights;
  }

  private parseReflection(
    response: string,
    memories: MemoryEntry[]
  ): { insights: InsightEntry[]; contradictions: string[]; promotions: string[] } {
    const now = new Date().toISOString();

    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);

        const insights: InsightEntry[] = (parsed.insights || []).map(
          (i: Record<string, unknown>) => ({
            id: randomUUID(),
            pattern: (i.pattern as string) || 'unnamed_pattern',
            summary: (i.summary as string) || '',
            supportingMemoryIds: (i.supportingIds as string[]) || [],
            importance: Math.max(0, Math.min(1, (i.importance as number) ?? 0.5)),
            createdAt: now,
          })
        );

        return {
          insights,
          contradictions: (parsed.contradictions as string[]) || [],
          promotions: (parsed.promotions as string[]) || [],
        };
      }
    } catch {
      // Fallback: create a single insight from the raw response
    }

    return {
      insights: [{
        id: randomUUID(),
        pattern: 'unstructured_reflection',
        summary: response.slice(0, 500),
        supportingMemoryIds: memories.map(m => m.id),
        importance: 0.5,
        createdAt: now,
      }],
      contradictions: [],
      promotions: [],
    };
  }
}
