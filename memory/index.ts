/**
 * MemoryManager — Unified memory API
 * 
 * Ties together all 5 memory components:
 * - WorkingMemory (hot tier, RAM)
 * - ArchivalStore (warm tier, LanceDB vectors)
 * - EntityExtractor (fact extraction from conversations)
 * - ConflictResolver (contradiction detection + resolution)
 * - ReflectionEngine (async "dreaming" consolidation)
 * - SkillAccumulator (Hermes-style skill learning)
 */

import { OllamaClient } from '../core/ollama-client.js';
import { WorkingMemory } from './working-memory.js';
import { ArchivalStore } from './archival-store.js';
import { EntityExtractor } from './entity-extractor.js';
import { ConflictResolver } from './conflict-resolver.js';
import { ReflectionEngine } from './reflection-engine.js';
import { SkillAccumulator } from './skill-accumulator.js';
import type {
  MemoryEntry, MemorySearchResult, EntityFact,
  InsightEntry, SkillEntry,
} from './types.js';
import { randomUUID } from 'crypto';

export {
  WorkingMemory,
  ArchivalStore,
  EntityExtractor,
  ConflictResolver,
  ReflectionEngine,
  SkillAccumulator,
};

export * from './types.js';

export class MemoryManager {
  readonly working: WorkingMemory;
  readonly archival: ArchivalStore;
  readonly extractor: EntityExtractor;
  readonly resolver: ConflictResolver;
  readonly reflection: ReflectionEngine;
  readonly skills: SkillAccumulator;

  private ollama: OllamaClient;
  private initialized = false;
  private entityStore: EntityFact[] = []; // In-memory entity cache

  constructor() {
    this.ollama = new OllamaClient();

    // Working memory evicts DOWN to archival store
    this.working = new WorkingMemory(50, async (evicted) => {
      await this.archival.store({
        text: evicted.value,
        type: 'reference',
        description: evicted.key,
        importance: evicted.importance,
        source: 'working-memory-eviction',
        tags: ['evicted'],
      });
    });

    this.archival = new ArchivalStore();
    this.extractor = new EntityExtractor(this.ollama);
    this.resolver = new ConflictResolver(this.ollama);
    this.reflection = new ReflectionEngine(this.ollama);
    this.skills = new SkillAccumulator(this.ollama);
  }

  /**
   * Initialize all stores (must call before use)
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    await this.archival.init();
    this.initialized = true;
  }

  /**
   * Remember something — the main entry point
   * 
   * 1. Stores in working memory (hot)
   * 2. Extracts entities/facts
   * 3. Checks for conflicts
   * 4. Stores resolved facts in archival (warm)
   */
  async remember(text: string, options?: {
    key?: string;
    importance?: number;
    source?: string;
    extractEntities?: boolean;
  }): Promise<{ memoryId: string; facts: EntityFact[] }> {
    await this.init();

    const key = options?.key || randomUUID().slice(0, 8);
    const importance = options?.importance ?? 0.5;
    const source = options?.source ?? 'conversation';

    // Hot tier: working memory
    await this.working.set(key, text, importance);

    // Extract entities if requested (default: true)
    let facts: EntityFact[] = [];
    if (options?.extractEntities !== false) {
      facts = await this.extractor.extract(text, source);

      // Resolve conflicts for each fact
      for (const fact of facts) {
        const conflicts = await this.resolver.detectConflicts(fact, this.entityStore);

        if (conflicts.length > 0) {
          for (const conflict of conflicts) {
            if (!conflict.isContradiction) continue;

            const resolution = this.resolver.resolve(fact, conflict.existingFact);

            switch (resolution.action) {
              case 'UPDATE':
                // Supersede old fact
                const idx = this.entityStore.indexOf(conflict.existingFact);
                if (idx >= 0) {
                  this.entityStore[idx] = this.resolver.supersede(
                    conflict.existingFact,
                    fact.subject + ':' + fact.predicate
                  );
                }
                this.entityStore.push(fact);
                break;
              case 'MERGE':
                if (resolution.mergedFact) {
                  this.entityStore.push(resolution.mergedFact);
                }
                break;
              case 'SKIP':
                break;
              case 'DELETE':
                const delIdx = this.entityStore.indexOf(conflict.existingFact);
                if (delIdx >= 0) this.entityStore.splice(delIdx, 1);
                this.entityStore.push(fact);
                break;
            }
          }
        } else {
          this.entityStore.push(fact);
        }
      }
    }

    // Warm tier: archival store
    const memoryId = await this.archival.store({
      text,
      type: facts.length > 0 ? 'entity' : 'reference',
      description: key,
      importance,
      source,
      tags: facts.map(f => f.predicate),
    });

    return { memoryId, facts };
  }

  /**
   * Recall — search across all memory tiers
   */
  async recall(query: string, topK: number = 5): Promise<{
    working: string;
    archival: MemorySearchResult[];
    skills: Array<{ skill: SkillEntry; similarity: number }>;
  }> {
    await this.init();

    // Search all tiers in parallel
    const [archival, skills] = await Promise.all([
      this.archival.search({ query, topK }),
      this.skills.findSkill(query, 3),
    ]);

    return {
      working: this.working.getContext(),
      archival,
      skills,
    };
  }

  /**
   * Reflect — run the dreaming phase (call async, not during conversation)
   */
  async reflect(): Promise<InsightEntry[]> {
    await this.init();

    // Get recent memories from archival store
    const recent = await this.archival.search({
      query: 'recent activity and interactions',
      topK: 20,
    });

    const memories = recent.map(r => r.entry);
    const result = await this.reflection.reflect(memories);

    // Store insights back as high-importance memories
    for (const insight of result.insights) {
      await this.archival.store({
        text: `[INSIGHT] ${insight.pattern}: ${insight.summary}`,
        type: 'insight',
        description: insight.pattern,
        importance: insight.importance,
        source: 'reflection-engine',
        tags: ['insight', 'consolidated'],
      });
    }

    return result.insights;
  }

  /**
   * Learn a skill from a completed task
   */
  async learnSkill(
    taskDescription: string,
    steps: string[],
    outcome: 'success' | 'failure'
  ): Promise<SkillEntry | null> {
    return this.skills.extractSkill(taskDescription, steps, outcome);
  }

  /**
   * Get current working context for prompt injection
   */
  getWorkingContext(): string {
    return this.working.getContext();
  }

  /**
   * Get all active (non-superseded) entity facts
   */
  getActiveFacts(): EntityFact[] {
    return this.entityStore.filter(f => !f.supersededBy);
  }

  /**
   * Run maintenance — decay pass + reflection
   */
  async maintain(): Promise<{
    decayed: number;
    purged: number;
    insights: InsightEntry[];
  }> {
    await this.init();

    const { decayed, purged } = await this.archival.decayPass();
    const insights = await this.reflect();

    return { decayed, purged, insights };
  }
}
