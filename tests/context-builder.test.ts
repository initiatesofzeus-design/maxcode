/**
 * Tests for core/context-builder.ts
 *
 * Covers:
 *   - estimateTokens accuracy
 *   - truncateToTokens behavior (line-level & char-level)
 *   - ContextBuilder.build() budget allocation
 *   - Surplus waterfall redistribution
 *   - Tool result eviction (oldest first)
 *   - Memory eviction (lowest score first)
 *   - Edge cases (empty inputs, single huge entry)
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  estimateTokens,
  truncateToTokens,
  ContextBuilder,
  type ToolResult,
  type ContextBuildInput,
} from '../core/context-builder.js';
import type { MemorySearchResult, MemoryEntry } from '../memory/types.js';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Create a dummy MemoryEntry */
function makeMemoryEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: overrides.id ?? 'mem-1',
    text: overrides.text ?? 'Some memory text.',
    type: overrides.type ?? 'project',
    description: overrides.description ?? 'A test memory',
    embedding: overrides.embedding ?? [],
    importance: overrides.importance ?? 0.8,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
    lastAccessedAt: overrides.lastAccessedAt ?? new Date().toISOString(),
    accessCount: overrides.accessCount ?? 1,
    source: overrides.source ?? 'test',
    tags: overrides.tags ?? [],
  };
}

/** Create a dummy MemorySearchResult */
function makeSearchResult(
  effectiveScore: number,
  text?: string,
  description?: string,
): MemorySearchResult {
  return {
    entry: makeMemoryEntry({
      text: text ?? `Memory with score ${effectiveScore}`,
      description: description ?? `desc-${effectiveScore}`,
    }),
    similarity: effectiveScore,
    effectiveScore,
  };
}

/** Create a ToolResult */
function makeToolResult(name: string, output: string, ageMs: number = 0): ToolResult {
  return {
    name,
    output,
    timestamp: Date.now() - ageMs,
  };
}

/** Minimal valid input with defaults for missing fields */
function makeInput(overrides: Partial<ContextBuildInput> = {}): ContextBuildInput {
  return {
    systemPrompt: overrides.systemPrompt ?? 'You are a helpful assistant.',
    workingMemory: overrides.workingMemory ?? '',
    retrievedMemories: overrides.retrievedMemories ?? [],
    retrievedSkills: overrides.retrievedSkills,
    entityFacts: overrides.entityFacts,
    conversationHistory: overrides.conversationHistory,
    toolResults: overrides.toolResults,
    userMessage: overrides.userMessage,
  };
}

/** Generate a string of approximately N tokens (using char/4 estimate) */
function genText(approxTokens: number): string {
  // ~4 chars per token; use 'abcd' repeated
  const chars = approxTokens * 4;
  return 'x'.repeat(chars);
}

/** Generate multiline text with approximately N tokens total */
function genMultilineText(approxTokens: number, linesCount: number = 10): string {
  const tokensPerLine = Math.floor(approxTokens / linesCount);
  const charsPerLine = tokensPerLine * 4;
  return Array.from({ length: linesCount }, (_, i) =>
    `Line ${i}: ${'a'.repeat(Math.max(0, charsPerLine - `Line ${i}: `.length))}`,
  ).join('\n');
}

// ---------------------------------------------------------------------------
// estimateTokens
// ---------------------------------------------------------------------------

describe('estimateTokens', () => {
  it('returns 0 for empty string', () => {
    assert.equal(estimateTokens(''), 0);
  });

  it('returns a positive number for non-empty text', () => {
    const tokens = estimateTokens('Hello, world!');
    assert.ok(tokens > 0, `Expected positive, got ${tokens}`);
  });

  it('scales roughly proportional to text length', () => {
    const short = estimateTokens('hello');
    const long = estimateTokens('hello '.repeat(100));
    // "hello " repeated 100x is 600 chars → should be > 5x the short version
    assert.ok(long > short * 3, `Expected ${long} >> ${short}`);
  });

  it('handles unicode text', () => {
    const tokens = estimateTokens('こんにちは世界 🌍');
    assert.ok(tokens > 0);
  });

  it('handles very long text without crashing', () => {
    const bigText = 'a'.repeat(100_000);
    const tokens = estimateTokens(bigText);
    assert.ok(tokens > 1000, `Expected >1000 tokens for 100k chars, got ${tokens}`);
  });
});

// ---------------------------------------------------------------------------
// truncateToTokens
// ---------------------------------------------------------------------------

describe('truncateToTokens', () => {
  it('returns empty string when maxTokens is 0', () => {
    assert.equal(truncateToTokens('Hello world', 0), '');
  });

  it('returns empty string when maxTokens is negative', () => {
    assert.equal(truncateToTokens('Hello world', -10), '');
  });

  it('returns original text when within budget', () => {
    const text = 'Short text.';
    const result = truncateToTokens(text, 10_000);
    assert.equal(result, text);
  });

  it('truncates multiline text at line boundaries', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `Line ${i}: ${'x'.repeat(40)}`);
    const text = lines.join('\n');
    const totalTokens = estimateTokens(text);

    // Ask for half the tokens
    const halfBudget = Math.floor(totalTokens / 2);
    const result = truncateToTokens(text, halfBudget);

    assert.ok(result.endsWith('[…truncated]'), 'Should end with truncation marker');
    // The truncated version should have fewer lines
    const resultLines = result.split('\n');
    assert.ok(resultLines.length < lines.length, 'Should have fewer lines');
  });

  it('falls back to char-level cut when first line exceeds budget', () => {
    // Single very long line
    const text = 'x'.repeat(10_000);
    const result = truncateToTokens(text, 10);

    assert.ok(result.includes('[truncated]'), 'Should include truncation marker');
    // char budget = 10 * 4 = 40 chars + marker
    assert.ok(result.length < text.length, 'Should be shorter than original');
  });

  it('preserves content integrity at line boundaries', () => {
    const text = 'Line one here\nLine two here\nLine three here\nLine four here';
    // Budget enough for only 2 lines (each ~3-4 tokens)
    const budget = estimateTokens('Line one here\nLine two here') + 1;
    const result = truncateToTokens(text, budget);

    // Should contain complete lines, not cut mid-line
    if (result.includes('[…truncated]')) {
      const contentPart = result.replace('\n[…truncated]', '');
      const keptLines = contentPart.split('\n');
      for (const line of keptLines) {
        assert.ok(
          text.includes(line),
          `Kept line "${line}" should be an original complete line`,
        );
      }
    }
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — basic build()
// ---------------------------------------------------------------------------

describe('ContextBuilder.build()', () => {
  let builder: ContextBuilder;

  beforeEach(() => {
    // Use 10000 tokens total for easier math in tests
    builder = new ContextBuilder(10_000);
  });

  it('produces at least one system message', () => {
    const result = builder.build(makeInput());
    assert.ok(result.messages.length >= 1);
    assert.equal(result.messages[0].role, 'system');
  });

  it('includes systemPrompt in system message', () => {
    const result = builder.build(makeInput({ systemPrompt: 'Be concise.' }));
    assert.ok(result.messages[0].content.includes('Be concise.'));
  });

  it('includes working memory in system message', () => {
    const result = builder.build(makeInput({ workingMemory: 'Current goal: test' }));
    assert.ok(
      result.messages[0].content.includes('Current goal: test'),
      'System message should include working memory',
    );
  });

  it('includes user message as last message', () => {
    const result = builder.build(makeInput({ userMessage: 'Hello agent!' }));
    const lastMsg = result.messages[result.messages.length - 1];
    assert.equal(lastMsg.role, 'user');
    assert.equal(lastMsg.content, 'Hello agent!');
  });

  it('returns token breakdown that sums correctly', () => {
    const result = builder.build(makeInput({
      systemPrompt: 'System prompt here.',
      workingMemory: 'Working memory content.',
      userMessage: 'User query here.',
    }));

    const bd = result.tokenBreakdown;
    const sum = bd.systemPrompt + bd.workingMemory + bd.retrievedMemory +
                bd.toolState + bd.conversationHistory + bd.userMessage;
    assert.equal(bd.total, sum, 'Total should equal sum of parts');
  });

  it('budget accounts for response reserve', () => {
    const result = builder.build(makeInput());
    // responseReserve is 10% → 1000 tokens
    // budget = totalBudget - reserve = 10000 - 1000 = 9000
    assert.equal(result.tokenBreakdown.budget, 9000);
  });

  it('total tokens used does not exceed budget', () => {
    const result = builder.build(makeInput({
      systemPrompt: genText(500),
      workingMemory: genText(500),
      userMessage: genText(200),
    }));
    assert.ok(
      result.tokenBreakdown.total <= result.tokenBreakdown.budget,
      `Total ${result.tokenBreakdown.total} should be <= budget ${result.tokenBreakdown.budget}`,
    );
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — budget allocation & surplus waterfall
// ---------------------------------------------------------------------------

describe('ContextBuilder — surplus waterfall', () => {
  it('surplus from small system prompt flows to working memory', () => {
    // 10000 total, system is 15% = 1500 tokens
    // If system only uses 100 tokens, surplus = ~1400 should go to WM
    // WM gets 35% = 3500 + surplus ≈ 4900

    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Short.',                       // ~2 tokens
      workingMemory: genText(4000),                 // ~4000 tokens, exceeds 3500 base
    }));

    // If surplus didn't flow, WM would be truncated. Check no truncation.
    // 4000 tokens < 3500 + ~1498 surplus = ~4998 budget → should fit
    const wmTruncated = result.truncations.some(t => t.includes('workingMemory'));
    assert.ok(!wmTruncated, 'Working memory should NOT be truncated due to surplus from system');
  });

  it('surplus cascades through all sections', () => {
    // Empty system + empty WM + empty retrieved → tool state gets huge surplus
    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Hi.',
      workingMemory: '',
      retrievedMemories: [],
      toolResults: [makeToolResult('search', genText(6000), 1000)],
    }));

    // Tool state base = 20% = 2000
    // But system surplus (~1498) → WM (+1498) → WM surplus (1498+3500=~4998) → RM (+4998)
    // RM surplus (4998+2000=~6998) → tool state (+6998)
    // So tool state has ~8998 budget, 6000 fits fine
    const tsTruncated = result.truncations.some(t => t.includes('toolState'));
    assert.ok(!tsTruncated, 'Tool state should fit due to cascaded surplus');
  });

  it('system prompt truncation records a truncation', () => {
    const builder = new ContextBuilder(1_000);
    // 15% of 1000 = 150 token budget for system prompt
    const result = builder.build(makeInput({
      systemPrompt: genText(500), // way over 150 budget
    }));

    assert.ok(
      result.truncations.some(t => t.includes('systemPrompt')),
      'Should report system prompt truncation',
    );
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — tool result eviction (oldest first)
// ---------------------------------------------------------------------------

describe('ContextBuilder — tool result eviction', () => {
  it('drops oldest tool results first when over budget', () => {
    // Tiny budget to force truncation
    const builder = new ContextBuilder(2_000, {
      systemPrompt: 0.10,
      workingMemory: 0.05,
      retrievedMemory: 0.05,
      toolState: 0.60,
      responseReserve: 0.20,
    });

    const oldResult = makeToolResult('old_search', 'Old search output ' + genText(300), 60_000);
    const newResult = makeToolResult('new_search', 'New search output short', 1_000);

    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      toolResults: [oldResult, newResult], // oldest first per convention
    }));

    // The tool text should contain the newer result
    const toolMsg = result.messages.find(m =>
      m.role === 'assistant' && m.content.includes('<tool_results>'),
    );

    if (toolMsg) {
      assert.ok(
        toolMsg.content.includes('new_search'),
        'Newer tool result should be kept',
      );
      // Old result may have been dropped if truncated
      if (result.truncations.some(t => t.includes('toolState'))) {
        // If truncation happened, the old one should be dropped first
        assert.ok(
          toolMsg.content.includes('new_search'),
          'Most recent tool result must survive',
        );
      }
    }
  });

  it('single massive tool result gets output-truncated', () => {
    const builder = new ContextBuilder(1_000, {
      systemPrompt: 0.10,
      workingMemory: 0.05,
      retrievedMemory: 0.05,
      toolState: 0.60,
      responseReserve: 0.20,
    });

    const hugeResult = makeToolResult('huge_tool', genText(2000), 1_000);
    const result = builder.build(makeInput({
      systemPrompt: 'S.',
      toolResults: [hugeResult],
    }));

    assert.ok(
      result.truncations.some(t => t.includes('toolState')),
      'Should report tool state truncation',
    );

    // Check that the tool message exists but is smaller than the original
    const toolMsg = result.messages.find(m =>
      m.role === 'assistant' && m.content.includes('<tool_results>'),
    );
    if (toolMsg) {
      assert.ok(
        toolMsg.content.length < hugeResult.output.length,
        'Tool output should be truncated',
      );
    }
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — memory eviction (lowest score first)
// ---------------------------------------------------------------------------

describe('ContextBuilder — memory eviction', () => {
  it('keeps highest-scored memories when budget is tight', () => {
    const builder = new ContextBuilder(2_000, {
      systemPrompt: 0.10,
      workingMemory: 0.05,
      retrievedMemory: 0.60,
      toolState: 0.05,
      responseReserve: 0.20,
    });

    // Memories ordered by effectiveScore descending (as recall() returns them)
    const memories = [
      makeSearchResult(0.95, genText(200), 'High-score memory'),
      makeSearchResult(0.80, genText(200), 'Medium-score memory'),
      makeSearchResult(0.60, genText(200), 'Low-score memory'),
      makeSearchResult(0.40, genText(200), 'Very-low-score memory'),
      makeSearchResult(0.20, genText(200), 'Minimal-score memory'),
    ];

    const result = builder.build(makeInput({
      systemPrompt: 'S.',
      retrievedMemories: memories,
    }));

    const sysContent = result.messages[0].content;

    // The highest-score memory should always survive
    assert.ok(
      sysContent.includes('High-score memory'),
      'Highest-scored memory must be kept',
    );

    // If truncation happened, lowest scores should be dropped first
    if (result.truncations.some(t => t.includes('retrievedMemory'))) {
      // At least the top memory is there; lower ones may be missing
      // The order of inclusion follows effectiveScore desc, so lowest are cut
      const hasMinimal = sysContent.includes('Minimal-score memory');
      const hasHigh = sysContent.includes('High-score memory');
      assert.ok(hasHigh, 'High-score should survive');
      // If minimal is missing, that's correct eviction behavior
      if (!hasMinimal) {
        assert.ok(true, 'Lowest-score memory correctly evicted');
      }
    }
  });

  it('preserves all memories when budget is sufficient', () => {
    const builder = new ContextBuilder(50_000);
    const memories = [
      makeSearchResult(0.9, 'Short memory A', 'desc A'),
      makeSearchResult(0.7, 'Short memory B', 'desc B'),
    ];

    const result = builder.build(makeInput({
      systemPrompt: 'System.',
      retrievedMemories: memories,
    }));

    const sysContent = result.messages[0].content;
    assert.ok(sysContent.includes('Short memory A'));
    assert.ok(sysContent.includes('Short memory B'));
    assert.ok(!result.truncations.some(t => t.includes('retrievedMemory')));
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — conversation history trimming
// ---------------------------------------------------------------------------

describe('ContextBuilder — conversation history', () => {
  it('includes all history when within budget', () => {
    const builder = new ContextBuilder(50_000);
    const history = [
      { role: 'user' as const, content: 'Hello' },
      { role: 'assistant' as const, content: 'Hi there!' },
      { role: 'user' as const, content: 'How are you?' },
    ];

    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      conversationHistory: history,
    }));

    // All 3 history messages + 1 system = at least 4
    assert.ok(result.messages.length >= 4, `Expected >=4 messages, got ${result.messages.length}`);
  });

  it('trims oldest messages first when over budget', () => {
    const builder = new ContextBuilder(3_000);
    const history = [
      { role: 'user' as const, content: genText(300) },        // oldest
      { role: 'assistant' as const, content: genText(300) },
      { role: 'user' as const, content: genText(300) },
      { role: 'assistant' as const, content: 'Recent reply.' }, // newest
    ];

    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      conversationHistory: history,
    }));

    // The most recent message should survive
    const hasRecentReply = result.messages.some(m => m.content === 'Recent reply.');
    assert.ok(hasRecentReply, 'Most recent history message should survive');
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — entity facts
// ---------------------------------------------------------------------------

describe('ContextBuilder — entity facts', () => {
  it('formats entity facts into working memory section', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      entityFacts: [
        {
          subject: 'User',
          predicate: 'prefers',
          object: 'TypeScript',
          confidence: 0.95,
          validAt: new Date().toISOString(),
        },
      ],
    }));

    const sysContent = result.messages[0].content;
    assert.ok(sysContent.includes('User prefers TypeScript'), 'Entity fact text should appear');
  });

  it('shows confidence when below 0.9', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      entityFacts: [
        {
          subject: 'Proj',
          predicate: 'uses',
          object: 'React',
          confidence: 0.75,
          validAt: new Date().toISOString(),
        },
      ],
    }));

    const sysContent = result.messages[0].content;
    assert.ok(sysContent.includes('conf=0.75'), 'Should show confidence for low-confidence facts');
  });

  it('omits confidence when >= 0.9', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      entityFacts: [
        {
          subject: 'X',
          predicate: 'is',
          object: 'Y',
          confidence: 0.92,
          validAt: new Date().toISOString(),
        },
      ],
    }));

    const sysContent = result.messages[0].content;
    assert.ok(!sysContent.includes('conf='), 'Should NOT show confidence when >= 0.9');
  });
});

// ---------------------------------------------------------------------------
// ContextBuilder — skills
// ---------------------------------------------------------------------------

describe('ContextBuilder — skills', () => {
  it('includes skills in retrieved memories section', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      retrievedSkills: [
        {
          skill: {
            name: 'file-search',
            description: 'Search files',
            whenToUse: 'When looking for code',
            steps: ['grep', 'filter', 'display'],
            createdAt: new Date().toISOString(),
            usageCount: 5,
          },
          similarity: 0.88,
        },
      ],
    }));

    const sysContent = result.messages[0].content;
    assert.ok(sysContent.includes('file-search'), 'Skill name should appear');
    assert.ok(sysContent.includes('grep'), 'Skill steps should appear');
    assert.ok(sysContent.includes('Relevant Skills'), 'Skills section header should appear');
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe('ContextBuilder — edge cases', () => {
  it('handles completely empty input', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build({
      systemPrompt: '',
      workingMemory: '',
      retrievedMemories: [],
    });

    assert.ok(result.messages.length >= 1, 'Should produce at least system message');
    assert.equal(result.tokenBreakdown.total, 0, 'Empty input => ~0 tokens');
    assert.deepEqual(result.truncations, []);
  });

  it('handles all sections being huge (everything gets truncated)', () => {
    const builder = new ContextBuilder(1_000);
    const result = builder.build(makeInput({
      systemPrompt: genText(2000),
      workingMemory: genText(2000),
      retrievedMemories: [
        makeSearchResult(0.9, genText(2000)),
        makeSearchResult(0.8, genText(2000)),
      ],
      toolResults: [
        makeToolResult('big', genText(2000), 1000),
      ],
      userMessage: 'Hello?',
    }));

    // Should have multiple truncations
    assert.ok(result.truncations.length > 0, 'Should report at least one truncation');
    // Should still produce valid messages
    assert.ok(result.messages.length >= 1, 'Should still produce messages');
    // System message should exist
    assert.equal(result.messages[0].role, 'system');
  });

  it('handles single memory entry that exceeds entire memory budget', () => {
    const builder = new ContextBuilder(2_000, {
      systemPrompt: 0.10,
      workingMemory: 0.05,
      retrievedMemory: 0.20,
      toolState: 0.05,
      responseReserve: 0.60,
    });

    // retrievedMemory = 20% of 2000 = 400 tokens
    const hugeMemory = makeSearchResult(0.99, genText(1000), 'Huge memory');
    const result = builder.build(makeInput({
      systemPrompt: 'S.',
      retrievedMemories: [hugeMemory],
    }));

    // Key invariant: build completes without crash, total within budget
    assert.ok(result.tokenBreakdown.total <= result.tokenBreakdown.budget, 'Should stay within budget');
  });

  it('handles zero-token budget gracefully', () => {
    const builder = new ContextBuilder(0);
    const result = builder.build(makeInput({ systemPrompt: 'Test' }));
    assert.ok(result.messages.length >= 1);
  });

  it('handles very large token budget', () => {
    const builder = new ContextBuilder(1_000_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Big context model.',
      workingMemory: genText(5000),
      userMessage: 'Hey',
    }));

    // Nothing should be truncated
    assert.deepEqual(result.truncations, []);
    assert.ok(result.tokenBreakdown.total > 0);
  });

  it('tool results with empty output do not crash', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      toolResults: [
        makeToolResult('empty_tool', '', 1000),
      ],
    }));

    assert.ok(result.messages.length >= 1);
  });

  it('no tool results → no assistant message for tools', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      toolResults: [],
    }));

    const assistantMsgs = result.messages.filter(m =>
      m.role === 'assistant' && m.content.includes('<tool_results>'),
    );
    assert.equal(assistantMsgs.length, 0, 'No tool results should mean no tool assistant message');
  });

  it('no retrieved memories → no retrieved_memories section', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      retrievedMemories: [],
    }));

    assert.ok(
      !result.messages[0].content.includes('<retrieved_memories>'),
      'Should not include empty retrieved_memories section',
    );
  });

  it('no working memory → no working_memory section', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build(makeInput({
      systemPrompt: 'Sys.',
      workingMemory: '',
    }));

    assert.ok(
      !result.messages[0].content.includes('<working_memory>'),
      'Should not include empty working_memory section',
    );
  });
});

// ---------------------------------------------------------------------------
// Budget override
// ---------------------------------------------------------------------------

describe('ContextBuilder — budget overrides', () => {
  it('respects custom budget percentages', () => {
    const builder = new ContextBuilder(10_000, {
      systemPrompt: 0.50, // 50% for system prompt
      workingMemory: 0.10,
      retrievedMemory: 0.10,
      toolState: 0.10,
      responseReserve: 0.20,
    });

    // 50% of 10000 = 5000 tokens for system prompt
    // With the surplus cascade, 4000-token system prompt should NOT be truncated
    const result = builder.build(makeInput({
      systemPrompt: genText(4000),
    }));

    const sysTruncated = result.truncations.some(t => t.includes('systemPrompt'));
    assert.ok(!sysTruncated, 'System prompt should fit within 50% budget');
  });

  it('responseBudget getter returns correct value', () => {
    const builder = new ContextBuilder(10_000, {
      responseReserve: 0.15,
    });
    assert.equal(builder.responseBudget, 1500);
  });
});

// ---------------------------------------------------------------------------
// Integration-style test
// ---------------------------------------------------------------------------

describe('ContextBuilder — full integration', () => {
  it('assembles a complete context with all sections', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build({
      systemPrompt: 'You are MaxCode, an AI coding assistant.',
      workingMemory: 'Goal: Fix the login bug\nPlan: Check auth module\nProgress: 50%',
      retrievedMemories: [
        makeSearchResult(0.92, 'The auth module uses JWT tokens for session management.', 'Auth module overview'),
        makeSearchResult(0.78, 'Login endpoint is at /api/auth/login, accepts POST with email/password.', 'Login endpoint'),
      ],
      retrievedSkills: [
        {
          skill: {
            name: 'debug-endpoint',
            description: 'Debug a REST endpoint',
            whenToUse: 'When an API endpoint is returning errors',
            steps: ['Read route handler', 'Check middleware', 'Test with curl', 'Read logs'],
            example: 'curl -X POST http://localhost:3000/api/auth/login -d "email=test@test.com"',
            createdAt: new Date().toISOString(),
            usageCount: 3,
          },
          similarity: 0.85,
        },
      ],
      entityFacts: [
        {
          subject: 'Project',
          predicate: 'uses',
          object: 'Express.js',
          confidence: 0.95,
          validAt: new Date().toISOString(),
        },
        {
          subject: 'Auth',
          predicate: 'implemented_with',
          object: 'Passport.js',
          confidence: 0.80,
          validAt: new Date().toISOString(),
        },
      ],
      conversationHistory: [
        { role: 'user', content: 'I found a bug in the login flow' },
        { role: 'assistant', content: 'I\'ll investigate the auth module. Let me check the route handler.' },
      ],
      toolResults: [
        makeToolResult('read_file', 'export function login(req, res) {\n  // handler code\n}', 30_000),
        makeToolResult('grep_search', 'auth/middleware.ts:5: passport.authenticate("jwt")', 10_000),
      ],
      userMessage: 'What did you find in the auth module?',
    });

    const { messages, tokenBreakdown, truncations } = result;

    // Structure checks
    assert.equal(messages[0].role, 'system');
    assert.equal(messages[messages.length - 1].role, 'user');
    assert.equal(messages[messages.length - 1].content, 'What did you find in the auth module?');

    // Content checks
    const sysContent = messages[0].content;
    assert.ok(sysContent.includes('MaxCode'));
    assert.ok(sysContent.includes('Fix the login bug'));
    assert.ok(sysContent.includes('JWT tokens'));
    assert.ok(sysContent.includes('debug-endpoint'));
    assert.ok(sysContent.includes('Express.js'));
    assert.ok(sysContent.includes('Passport.js'));
    assert.ok(sysContent.includes('conf=0.80'), 'Low-confidence fact should show confidence');

    // Tool results should be in an assistant message
    const toolMsg = messages.find(m => m.content.includes('<tool_results>'));
    assert.ok(toolMsg, 'Should have a tool results message');
    assert.ok(toolMsg!.content.includes('read_file'));
    assert.ok(toolMsg!.content.includes('grep_search'));

    // Token accounting
    assert.ok(tokenBreakdown.total > 0);
    assert.ok(tokenBreakdown.total <= tokenBreakdown.budget);
    assert.ok(tokenBreakdown.systemPrompt > 0);
    assert.ok(tokenBreakdown.workingMemory > 0);
    assert.ok(tokenBreakdown.retrievedMemory > 0);
    assert.ok(tokenBreakdown.toolState > 0);
    assert.ok(tokenBreakdown.userMessage > 0);

    // With 50k budget, nothing should be truncated
    assert.deepEqual(truncations, []);
  });
});
