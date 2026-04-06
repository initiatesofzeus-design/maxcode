/**
 * Working Memory — Hot tier (in-RAM)
 * 
 * LRU cache for current session context. Max 50 entries.
 * When evicted, entries flow DOWN to archival store (warm tier).
 * This is what gets injected into every prompt as "working context".
 * 
 * From Hindsight architecture: "Don't flood the prompt with irrelevant history.
 * Selectively retrieve only what is semantically and temporally relevant."
 */

import type { MemoryEntry } from './types.js';

export interface WorkingMemoryEntry {
  key: string;
  value: string;
  importance: number;
  addedAt: number;
  lastAccessedAt: number;
  accessCount: number;
  metadata?: Record<string, unknown>;
}

export type EvictionCallback = (entry: WorkingMemoryEntry) => Promise<void>;

export class WorkingMemory {
  private store: Map<string, WorkingMemoryEntry> = new Map();
  private maxEntries: number;
  private onEvict?: EvictionCallback;

  constructor(maxEntries: number = 50, onEvict?: EvictionCallback) {
    this.maxEntries = maxEntries;
    this.onEvict = onEvict;
  }

  /**
   * Set a value in working memory. Triggers LRU eviction if full.
   */
  async set(key: string, value: string, importance: number = 0.5, metadata?: Record<string, unknown>): Promise<void> {
    // If key exists, update it
    if (this.store.has(key)) {
      const existing = this.store.get(key)!;
      existing.value = value;
      existing.importance = Math.max(existing.importance, importance);
      existing.lastAccessedAt = Date.now();
      existing.accessCount++;
      if (metadata) existing.metadata = { ...existing.metadata, ...metadata };
      // Move to end (most recent)
      this.store.delete(key);
      this.store.set(key, existing);
      return;
    }

    // Evict if at capacity
    while (this.store.size >= this.maxEntries) {
      await this.evictLRU();
    }

    this.store.set(key, {
      key,
      value,
      importance,
      addedAt: Date.now(),
      lastAccessedAt: Date.now(),
      accessCount: 0,
      metadata,
    });
  }

  /**
   * Get a value, updating access time (resurrection)
   */
  get(key: string): WorkingMemoryEntry | undefined {
    const entry = this.store.get(key);
    if (entry) {
      entry.lastAccessedAt = Date.now();
      entry.accessCount++;
      // Move to end (most recent)
      this.store.delete(key);
      this.store.set(key, entry);
    }
    return entry;
  }

  /**
   * Get all entries sorted by recency
   */
  getAll(): WorkingMemoryEntry[] {
    return Array.from(this.store.values()).sort(
      (a, b) => b.lastAccessedAt - a.lastAccessedAt
    );
  }

  /**
   * Get working context as formatted string for prompt injection
   */
  getContext(): string {
    const entries = this.getAll();
    if (entries.length === 0) return '';

    return entries
      .map(e => `[${e.key}] ${e.value}`)
      .join('\n');
  }

  /**
   * Evict the least recently used, lowest importance entry
   */
  async evictLRU(): Promise<WorkingMemoryEntry | undefined> {
    if (this.store.size === 0) return undefined;

    // Score: lower = more evictable
    let worstKey: string | null = null;
    let worstScore = Infinity;

    for (const [key, entry] of this.store) {
      const recency = (Date.now() - entry.lastAccessedAt) / (1000 * 60); // minutes ago
      const score = entry.importance * (1 + entry.accessCount * 0.1) - recency * 0.01;
      if (score < worstScore) {
        worstScore = score;
        worstKey = key;
      }
    }

    if (worstKey) {
      const evicted = this.store.get(worstKey)!;
      this.store.delete(worstKey);

      // Flow down to archival store
      if (this.onEvict) {
        await this.onEvict(evicted);
      }

      return evicted;
    }

    return undefined;
  }

  /**
   * Manually evict a specific key
   */
  async evict(key: string): Promise<WorkingMemoryEntry | undefined> {
    const entry = this.store.get(key);
    if (entry) {
      this.store.delete(key);
      if (this.onEvict) {
        await this.onEvict(entry);
      }
    }
    return entry;
  }

  /**
   * Clear all working memory
   */
  async flush(): Promise<void> {
    for (const key of Array.from(this.store.keys())) {
      await this.evict(key);
    }
  }

  get size(): number {
    return this.store.size;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }
}
