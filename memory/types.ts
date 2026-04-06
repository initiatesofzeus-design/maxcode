/**
 * Memory Types — ported from the reference 4-type taxonomy
 * Enhanced with vector embeddings and temporal decay
 * 
 * the reference approach: flat markdown files with frontmatter, no vectors
 * Our approach: LanceDB vectors + markdown files + temporal decay + heartbeat
 */

export type MemoryType = 'user' | 'feedback' | 'project' | 'reference' | 'procedure' | 'insight' | 'entity';

export enum MemoryTier {
  HOT = 'hot',     // Working memory (RAM, current session)
  WARM = 'warm',   // Archival store (LanceDB vectors)
  COLD = 'cold',   // Knowledge graph (entity relationships)
}

export interface MemoryEntry {
  /** Unique identifier */
  id: string;

  /** The memory content */
  text: string;

  /** Memory type (the reference taxonomy + procedure) */
  type: MemoryType;

  /** One-line description for relevance matching */
  description: string;

  /** Vector embedding (from nomic-embed-text, 768d) */
  embedding: number[];

  /** Base importance score (0.0 - 1.0) */
  importance: number;

  /** When this memory was created */
  createdAt: string;

  /** When this memory was last accessed/retrieved */
  lastAccessedAt: string;

  /** How many times this memory has been retrieved */
  accessCount: number;

  /** Source: which session or context created this */
  source: string;

  /** Tags for filtering */
  tags: string[];

  /** When this fact was actually true in the real world (bi-temporal) */
  validAt?: string;

  /** If superseded by a newer fact */
  supersededBy?: string;

  /** When this memory was superseded */
  supersededAt?: string;
}

export interface MemoryQuery {
  /** The text to search for (will be embedded) */
  query: string;

  /** Max results to return */
  topK?: number;

  /** Minimum similarity threshold */
  minSimilarity?: number;

  /** Filter by type */
  type?: MemoryType;

  /** Filter by tags */
  tags?: string[];
}

export interface MemorySearchResult {
  entry: MemoryEntry;
  similarity: number;
  effectiveScore: number;
}

/** Extracted entity fact (subject-predicate-object triple) */
export interface EntityFact {
  subject: string;
  predicate: string;
  object: string;
  confidence: number;
  validAt: string;
  supersededBy?: string;
  supersededAt?: string;
  source?: string;
}

/** Consolidated insight from reflection */
export interface InsightEntry {
  id: string;
  pattern: string;
  summary: string;
  supportingMemoryIds: string[];
  importance: number;
  createdAt: string;
}

/** Learned skill from successful tasks */
export interface SkillEntry {
  name: string;
  description: string;
  whenToUse: string;
  steps: string[];
  example?: string;
  embedding?: number[];
  createdAt: string;
  usageCount: number;
}

/** Conflict resolution action */
export type ConflictAction = 'UPDATE' | 'DELETE' | 'SKIP' | 'MERGE';

export interface ConflictResult {
  action: ConflictAction;
  reason: string;
  mergedFact?: EntityFact;
}

/**
 * Compute effective score with temporal decay and access boost
 * 
 * From MemGPT/Letta video: memories decay over time unless accessed,
 * in which case they get strengthened. This prevents context bloat
 * while keeping frequently-used memories alive.
 */
export function computeEffectiveScore(
  entry: MemoryEntry,
  similarity: number,
  decayRate: number = 0.05,
): number {
  const now = Date.now();
  const lastAccess = new Date(entry.lastAccessedAt).getTime();
  const daysSinceAccess = (now - lastAccess) / (1000 * 60 * 60 * 24);

  // Temporal decay: importance drops over time
  const decayedImportance = entry.importance * Math.exp(-decayRate * daysSinceAccess);

  // Access boost: frequently accessed memories stay strong
  const accessBoost = 1 + Math.log(entry.accessCount + 1) * 0.1;

  // Type weight: feedback is highest priority (the reference insight)
  const typeWeights: Record<MemoryType, number> = {
    feedback: 1.0,
    user: 0.9,
    project: 0.7,
    procedure: 0.8,
    reference: 0.6,
    insight: 0.85,
    entity: 0.75,
  };
  const typeWeight = typeWeights[entry.type] ?? 0.7;

  // Composite: similarity * decayed importance * access boost * type weight
  return similarity * decayedImportance * accessBoost * typeWeight;
}
