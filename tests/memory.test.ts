/**
 * Memory system integration tests
 * Run with: npx tsx --test tests/memory.test.ts
 */
import { describe, it } from 'node:test';
import * as assert from 'node:assert';

// Test the types compile correctly
import {
  type MemoryEntry, type EntityFact, type InsightEntry, type SkillEntry,
  type ConflictAction, type ConflictResult, MemoryTier,
  computeEffectiveScore,
} from '../memory/types.js';

describe('MemoryTier', () => {
  it('has correct values', () => {
    assert.strictEqual(MemoryTier.HOT, 'hot');
    assert.strictEqual(MemoryTier.WARM, 'warm');
    assert.strictEqual(MemoryTier.COLD, 'cold');
  });
});

describe('computeEffectiveScore', () => {
  it('returns positive score for fresh important memory', () => {
    const entry: MemoryEntry = {
      id: 'test-1',
      text: 'test memory',
      type: 'user',
      description: 'test',
      embedding: [],
      importance: 0.9,
      createdAt: new Date().toISOString(),
      lastAccessedAt: new Date().toISOString(),
      accessCount: 5,
      source: 'test',
      tags: [],
    };

    const score = computeEffectiveScore(entry, 0.8);
    assert.ok(score > 0, `Expected positive score, got ${score}`);
  });

  it('decays score for old unaccessed memories', () => {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const entry: MemoryEntry = {
      id: 'test-2',
      text: 'old memory',
      type: 'reference',
      description: 'old',
      embedding: [],
      importance: 0.5,
      createdAt: thirtyDaysAgo,
      lastAccessedAt: thirtyDaysAgo,
      accessCount: 0,
      source: 'test',
      tags: [],
    };

    const oldScore = computeEffectiveScore(entry, 0.8);

    const freshEntry = { ...entry, lastAccessedAt: new Date().toISOString(), accessCount: 10 };
    const freshScore = computeEffectiveScore(freshEntry, 0.8);

    assert.ok(freshScore > oldScore, `Fresh score ${freshScore} should be > old score ${oldScore}`);
  });

  it('weights feedback type highest', () => {
    const base: MemoryEntry = {
      id: 'test-3',
      text: 'test',
      type: 'feedback',
      description: 'test',
      embedding: [],
      importance: 0.5,
      createdAt: new Date().toISOString(),
      lastAccessedAt: new Date().toISOString(),
      accessCount: 1,
      source: 'test',
      tags: [],
    };

    const feedbackScore = computeEffectiveScore(base, 0.8);
    const referenceScore = computeEffectiveScore({ ...base, type: 'reference' }, 0.8);

    assert.ok(feedbackScore > referenceScore, `Feedback ${feedbackScore} should be > reference ${referenceScore}`);
  });
});

describe('EntityFact type', () => {
  it('can create a valid fact', () => {
    const fact: EntityFact = {
      subject: 'project',
      predicate: 'uses',
      object: 'TypeScript',
      confidence: 0.9,
      validAt: new Date().toISOString(),
    };
    assert.strictEqual(fact.subject, 'project');
    assert.strictEqual(fact.confidence, 0.9);
    assert.strictEqual(fact.supersededBy, undefined);
  });
});

describe('WorkingMemory (unit)', () => {
  it('basic Map operations work for memory simulation', () => {
    const store = new Map<string, { value: string; importance: number }>();
    store.set('lang', { value: 'TypeScript', importance: 0.9 });
    store.set('db', { value: 'PostgreSQL', importance: 0.7 });

    assert.strictEqual(store.size, 2);
    assert.strictEqual(store.get('lang')?.value, 'TypeScript');

    // LRU eviction simulation
    store.delete('db');
    assert.strictEqual(store.size, 1);
    assert.ok(!store.has('db'));
  });
});
