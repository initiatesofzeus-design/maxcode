/**
 * Conflict Resolver — Detect and resolve contradictory facts
 * 
 * From Mem0: "When new information contradicts old data, update the memory
 * state rather than keeping both conflicting facts."
 * 
 * Uses temporal priority (newer wins) + confidence scores + semantic similarity.
 */

import { OllamaClient } from '../core/ollama-client.js';
import type { EntityFact, ConflictAction, ConflictResult } from './types.js';

export interface ConflictDetection {
  existingFact: EntityFact;
  similarity: number;
  isContradiction: boolean;
}

export class ConflictResolver {
  private ollama: OllamaClient;

  constructor(ollama?: OllamaClient) {
    this.ollama = ollama || new OllamaClient();
  }

  /**
   * Detect potential conflicts between a new fact and existing facts
   */
  async detectConflicts(
    newFact: EntityFact,
    existingFacts: EntityFact[]
  ): Promise<ConflictDetection[]> {
    const conflicts: ConflictDetection[] = [];

    // Embed the new fact
    const newText = `${newFact.subject} ${newFact.predicate} ${newFact.object}`;
    const newEmbed = await this.ollama.embed(newText);

    for (const existing of existingFacts) {
      if (existing.supersededBy) continue; // already superseded

      const existText = `${existing.subject} ${existing.predicate} ${existing.object}`;
      const existEmbed = await this.ollama.embed(existText);

      const similarity = this.cosineSimilarity(newEmbed, existEmbed);

      // Same subject + similar predicate = potential conflict
      if (similarity > 0.7 && this.sameSubject(newFact, existing)) {
        const isContradiction = similarity > 0.75 &&
          !this.sameObject(newFact, existing);

        conflicts.push({
          existingFact: existing,
          similarity,
          isContradiction,
        });
      }
    }

    return conflicts.sort((a, b) => b.similarity - a.similarity);
  }

  /**
   * Resolve a conflict between two facts
   */
  resolve(newFact: EntityFact, conflicting: EntityFact): ConflictResult {
    // Same fact, same value — skip duplicate
    if (this.sameObject(newFact, conflicting) && this.samePredicate(newFact, conflicting)) {
      return {
        action: 'SKIP',
        reason: 'Duplicate fact — already stored',
      };
    }

    // Newer + higher confidence = UPDATE
    const newTime = new Date(newFact.validAt).getTime();
    const oldTime = new Date(conflicting.validAt).getTime();

    if (newTime >= oldTime && newFact.confidence >= conflicting.confidence) {
      return {
        action: 'UPDATE',
        reason: `Newer fact (${newFact.validAt}) supersedes older (${conflicting.validAt}) with equal/higher confidence`,
      };
    }

    // Newer but lower confidence — merge both perspectives
    if (newTime > oldTime && newFact.confidence < conflicting.confidence) {
      return {
        action: 'MERGE',
        reason: 'Newer but less confident — keeping both with temporal context',
        mergedFact: {
          subject: newFact.subject,
          predicate: newFact.predicate,
          object: `${conflicting.object} → ${newFact.object} (updated)`,
          confidence: (newFact.confidence + conflicting.confidence) / 2,
          validAt: newFact.validAt,
          source: newFact.source,
        },
      };
    }

    // Older fact with higher confidence — skip the new one
    if (newTime < oldTime) {
      return {
        action: 'SKIP',
        reason: 'Existing fact is more recent',
      };
    }

    // Default: update (prefer new information)
    return {
      action: 'UPDATE',
      reason: 'Default: newer information preferred',
    };
  }

  /**
   * Apply supersession — mark old fact as superseded
   */
  supersede(oldFact: EntityFact, newFactId: string): EntityFact {
    return {
      ...oldFact,
      supersededBy: newFactId,
      supersededAt: new Date().toISOString(),
    };
  }

  private sameSubject(a: EntityFact, b: EntityFact): boolean {
    return a.subject.toLowerCase().trim() === b.subject.toLowerCase().trim();
  }

  private samePredicate(a: EntityFact, b: EntityFact): boolean {
    return a.predicate.toLowerCase().trim() === b.predicate.toLowerCase().trim();
  }

  private sameObject(a: EntityFact, b: EntityFact): boolean {
    return a.object.toLowerCase().trim() === b.object.toLowerCase().trim();
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }
}
