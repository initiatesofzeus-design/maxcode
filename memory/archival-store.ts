/**
 * Archival Memory Store — LanceDB-backed vector storage on 3090
 * 
 * This improves on typical agent memory. Flat file
 * markdown files with no semantic search. We add:
 * - Vector embeddings via nomic-embed-text (Ollama, local GPU)
 * - Semantic search via LanceDB (Rust-based, zero-copy)
 * - Temporal decay with resurrection on access
 * - Deduplication via embedding distance
 * 
 * From the MemGPT/Letta transcript: the key insight is that the AI
 * decides what's worth remembering and how to categorize it.
 * The "heartbeat" mechanism lets the agent pause and remember before speaking.
 */

import { connect, type Connection, type Table } from '@lancedb/lancedb';
import { OllamaClient } from '../core/ollama-client.js';
import { config } from '../core/config.js';
import {
  type MemoryEntry, type MemoryQuery, type MemorySearchResult,
  computeEffectiveScore,
} from './types.js';
import { existsSync, mkdirSync } from 'fs';
import { randomUUID } from 'crypto';

export class ArchivalStore {
  private db: Connection | null = null;
  private table: Table | null = null;
  private ollama: OllamaClient;
  private dbPath: string;
  private embeddingDim = 768; // nomic-embed-text dimension

  constructor(dbPath?: string) {
    this.dbPath = dbPath || config.memoryStorePath;
    this.ollama = new OllamaClient();
  }

  async init(): Promise<void> {
    if (!existsSync(this.dbPath)) {
      mkdirSync(this.dbPath, { recursive: true });
    }

    this.db = await connect(this.dbPath);

    // Check if table exists
    const tables = await this.db.tableNames();
    if (tables.includes('memories')) {
      this.table = await this.db.openTable('memories');
    } else {
      // Create with a seed row (LanceDB requires data to infer schema)
      const seedEntry = this.createSeedEntry();
      this.table = await this.db.createTable('memories', [seedEntry]);
    }
  }

  private createSeedEntry(): Record<string, unknown> {
    return {
      id: '__seed__',
      text: 'Memory store initialized',
      type: 'reference',
      description: 'Seed entry',
      vector: new Array(this.embeddingDim).fill(0),
      importance: 0,
      createdAt: new Date().toISOString(),
      lastAccessedAt: new Date().toISOString(),
      accessCount: 0,
      source: 'system',
      tags: '[]',
    };
  }

  /**
   * Store a new memory with automatic embedding
   */
  async store(memory: Omit<MemoryEntry, 'id' | 'embedding' | 'createdAt' | 'lastAccessedAt' | 'accessCount'>): Promise<string> {
    if (!this.table) throw new Error('Store not initialized. Call init() first.');

    // Generate embedding
    const embedding = await this.ollama.embed(memory.text);

    // Check for duplicates (cosine similarity > 0.95 = same memory)
    const existing = await this.search({
      query: memory.text,
      topK: 1,
      minSimilarity: 0.95,
    });

    if (existing.length > 0) {
      // Update existing instead of creating duplicate
      const existingEntry = existing[0].entry;
      await this.update(existingEntry.id, {
        text: memory.text,
        importance: Math.max(existingEntry.importance, memory.importance),
        lastAccessedAt: new Date().toISOString(),
        accessCount: existingEntry.accessCount + 1,
      });
      return existingEntry.id;
    }

    const id = randomUUID();
    const now = new Date().toISOString();

    await this.table.add([{
      id,
      text: memory.text,
      type: memory.type,
      description: memory.description,
      vector: embedding,
      importance: memory.importance,
      createdAt: now,
      lastAccessedAt: now,
      accessCount: 0,
      source: memory.source,
      tags: JSON.stringify(memory.tags),
    }]);

    return id;
  }

  /**
   * Semantic search — the core advantage over the reference flat file system
   */
  async search(query: MemoryQuery): Promise<MemorySearchResult[]> {
    if (!this.table) throw new Error('Store not initialized. Call init() first.');

    const topK = query.topK ?? config.memory.retrievalTopK;
    const minSimilarity = query.minSimilarity ?? config.memory.similarityThreshold;

    // Embed the query
    const queryEmbedding = await this.ollama.embed(query.query);

    // LanceDB vector search
    let searchBuilder = this.table.search(queryEmbedding).limit(topK * 2); // fetch extra, filter later

    // Type filter
    if (query.type) {
      searchBuilder = searchBuilder.where(`type = '${query.type}'`);
    }

    const rawResults = await searchBuilder.toArray();

    // Convert to MemorySearchResult with effective scoring
    const results: MemorySearchResult[] = [];

    for (const row of rawResults) {
      if (row.id === '__seed__') continue;

      // LanceDB returns _distance (L2), convert to cosine similarity
      const distance = row._distance ?? 1;
      const similarity = 1 / (1 + distance); // approximate cosine from L2

      if (similarity < minSimilarity) continue;

      const entry: MemoryEntry = {
        id: row.id as string,
        text: row.text as string,
        type: row.type as MemoryEntry['type'],
        description: row.description as string,
        embedding: row.vector as number[],
        importance: row.importance as number,
        createdAt: row.createdAt as string,
        lastAccessedAt: row.lastAccessedAt as string,
        accessCount: row.accessCount as number,
        source: row.source as string,
        tags: JSON.parse((row.tags as string) || '[]'),
      };

      const effectiveScore = computeEffectiveScore(entry, similarity, config.memory.decayRate);

      results.push({ entry, similarity, effectiveScore });
    }

    // Sort by effective score (temporal decay + access boost + type weight)
    results.sort((a, b) => b.effectiveScore - a.effectiveScore);

    // Update access timestamps for retrieved memories (resurrection)
    for (const result of results.slice(0, topK)) {
      await this.touchMemory(result.entry.id);
    }

    return results.slice(0, topK);
  }

  /**
   * Update access time and count (the "resurrection" mechanic)
   * From MemGPT transcript: accessed memories get strengthened
   */
  private async touchMemory(id: string): Promise<void> {
    if (!this.table) return;
    try {
      await this.table.update({
        where: `id = '${id}'`,
        values: {
          lastAccessedAt: new Date().toISOString(),
          // Can't increment in LanceDB update, but we can approximate
        },
      });
    } catch {
      // Non-critical, don't fail the search
    }
  }

  /**
   * Update an existing memory
   */
  async update(id: string, updates: Partial<Pick<MemoryEntry, 'text' | 'importance' | 'lastAccessedAt' | 'accessCount'>>): Promise<void> {
    if (!this.table) throw new Error('Store not initialized.');

    const values: Record<string, unknown> = {};
    if (updates.text !== undefined) values.text = updates.text;
    if (updates.importance !== undefined) values.importance = updates.importance;
    if (updates.lastAccessedAt !== undefined) values.lastAccessedAt = updates.lastAccessedAt;
    if (updates.accessCount !== undefined) values.accessCount = updates.accessCount;

    // Re-embed if text changed
    if (updates.text) {
      values.vector = await this.ollama.embed(updates.text);
    }

    await this.table.update({ where: `id = '${id}'`, values: values as Record<string, any> });
  }

  /**
   * Delete a memory
   */
  async delete(id: string): Promise<void> {
    if (!this.table) throw new Error('Store not initialized.');
    await this.table.delete(`id = '${id}'`);
  }

  /**
   * Get total memory count
   */
  async count(): Promise<number> {
    if (!this.table) return 0;
    return await this.table.countRows() - 1; // exclude seed
  }

  /**
   * Run decay pass — reduce importance of stale memories
   * Called during "dream" consolidation (from the reference autoDream concept)
   */
  async decayPass(decayRate?: number): Promise<{ decayed: number; purged: number }> {
    if (!this.table) return { decayed: 0, purged: 0 };
    const rate = decayRate ?? config.memory.decayRate;

    const all = await this.table.search(new Array(this.embeddingDim).fill(0))
      .limit(10000)
      .toArray();

    let decayed = 0;
    let purged = 0;
    const now = Date.now();

    for (const row of all) {
      if (row.id === '__seed__') continue;

      const lastAccess = new Date(row.lastAccessedAt as string).getTime();
      const daysSince = (now - lastAccess) / (1000 * 60 * 60 * 24);
      const currentImportance = row.importance as number;
      const newImportance = currentImportance * Math.exp(-rate * daysSince);

      if (newImportance < 0.01) {
        // Purge memories that have decayed to near-zero
        await this.delete(row.id as string);
        purged++;
      } else if (newImportance < currentImportance * 0.95) {
        // Only update if meaningful decay occurred
        await this.table.update({
          where: `id = '${row.id}'`,
          values: { importance: newImportance },
        });
        decayed++;
      }
    }

    return { decayed, purged };
  }
}
