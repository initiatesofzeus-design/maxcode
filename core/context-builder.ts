/**
 * Context Builder — Assembles the context window with token budgets
 *
 * Takes working memory, retrieved memories, tool state, and system prompt,
 * then packs them into a ChatMessage[] array that fits within the model's
 * context window according to config.contextBudget percentages.
 *
 * Token counting uses tiktoken (cl100k_base) with a char/4 fallback.
 * When sections exceed their budget, older tool results are truncated first,
 * then older memories, preserving the most recent and relevant context.
 */

import { config } from './config.js';
import type { ChatMessage } from './minimax-client.js';
import type { MemorySearchResult, SkillEntry, EntityFact } from '../memory/types.js';

// ---------------------------------------------------------------------------
// Tiktoken singleton — lazy-loaded, graceful fallback
// ---------------------------------------------------------------------------

import { createRequire } from 'module';

interface TokenEncoder {
  encode(text: string): { length: number };
  free?(): void;
}

let _encoder: TokenEncoder | null = null;
let _tiktokenFailed = false;

/** Char/4 fallback when tiktoken is unavailable */
const FALLBACK_ENCODER: TokenEncoder = {
  encode: (text: string) => ({ length: Math.ceil(text.length / 4) }),
};

function getEncoder(): TokenEncoder {
  if (_encoder) return _encoder;

  if (!_tiktokenFailed) {
    try {
      // Use createRequire for CJS interop in ESM (NodeNext + "type": "module")
      const require = createRequire(import.meta.url);
      const tiktoken = require('tiktoken') as typeof import('tiktoken');
      _encoder = tiktoken.get_encoding('cl100k_base');
      return _encoder;
    } catch {
      _tiktokenFailed = true;
      console.warn('[ContextBuilder] tiktoken unavailable — falling back to char/4 estimate');
    }
  }

  // Fallback encoder: ~4 chars per token (reasonable approximation)
  return FALLBACK_ENCODER;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Estimate the number of tokens in `text` using tiktoken cl100k_base.
 * Falls back to a char/4 heuristic if tiktoken cannot be loaded.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return getEncoder().encode(text).length;
}

/**
 * Truncate `text` to at most `maxTokens` tokens.
 * Truncation is performed on a line-by-line basis to avoid splitting mid-word
 * inside structured content. If the very first line already exceeds the budget,
 * we fall back to a character-level cut (maxTokens × 4 chars).
 */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return '';
  if (estimateTokens(text) <= maxTokens) return text;

  const lines = text.split('\n');
  const kept: string[] = [];
  let tokens = 0;

  for (const line of lines) {
    const lineTokens = estimateTokens(line);
    if (tokens + lineTokens > maxTokens) break;
    kept.push(line);
    tokens += lineTokens;
  }

  if (kept.length > 0) {
    return kept.join('\n') + '\n[…truncated]';
  }

  // Edge case: first line alone exceeds budget — do char-level cut
  const charBudget = maxTokens * 4;
  return text.slice(0, charBudget) + '…[truncated]';
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A single tool result with timestamp for age-based eviction. */
export interface ToolResult {
  /** Tool / action name */
  name: string;
  /** The tool's output text */
  output: string;
  /** Unix-ms timestamp when this result was produced */
  timestamp: number;
}

/** Input to ContextBuilder.build() */
export interface ContextBuildInput {
  /** The system prompt (personality, instructions, etc.) */
  systemPrompt: string;

  /** Working memory context string (from WorkingMemory.getContext()) */
  workingMemory: string;

  /** Retrieved archival memories (from recall()) */
  retrievedMemories: MemorySearchResult[];

  /** Retrieved relevant skills */
  retrievedSkills?: Array<{ skill: SkillEntry; similarity: number }>;

  /** Active entity facts (from MemoryManager.getActiveFacts()) */
  entityFacts?: EntityFact[];

  /** Prior conversation history (oldest first) */
  conversationHistory?: ChatMessage[];

  /** Ordered tool results (oldest first) */
  toolResults?: ToolResult[];

  /** Optional user message that triggered this context assembly */
  userMessage?: string;
}

/** Metadata about how the budget was allocated */
export interface ContextBuildResult {
  messages: ChatMessage[];
  tokenBreakdown: {
    systemPrompt: number;
    workingMemory: number;
    retrievedMemory: number;
    toolState: number;
    conversationHistory: number;
    userMessage: number;
    total: number;
    budget: number;
  };
  truncations: string[];
}

// ---------------------------------------------------------------------------
// ContextBuilder
// ---------------------------------------------------------------------------

export class ContextBuilder {
  private totalBudget: number;
  private budgetPcts: typeof config.contextBudget;

  /**
   * @param totalContextTokens Total model context window size (default 128 000)
   * @param budgetOverrides    Override individual budget percentages
   */
  constructor(
    totalContextTokens: number = 128_000,
    budgetOverrides?: Partial<typeof config.contextBudget>,
  ) {
    this.totalBudget = totalContextTokens;
    this.budgetPcts = { ...config.contextBudget, ...budgetOverrides };
  }

  // -----------------------------------------------------------------------
  // Budget helpers
  // -----------------------------------------------------------------------

  /** Absolute token budget for a named section */
  private sectionBudget(section: keyof typeof config.contextBudget): number {
    return Math.floor(this.totalBudget * this.budgetPcts[section]);
  }

  /** How many tokens are available for the LLM response */
  get responseBudget(): number {
    return this.sectionBudget('responseReserve');
  }

  // -----------------------------------------------------------------------
  // build()
  // -----------------------------------------------------------------------

  /**
   * Assemble a ChatMessage[] array from the supplied context pieces.
   *
   * Budget allocation order:
   *   1. System prompt  (15 %)
   *   2. Working memory (35 %)
   *   3. Retrieved memories (20 %)
   *   4. Tool state     (20 %)
   *   5. Response reserve (10 %) — not placed in messages, just reserved
   *
   * If any section is under-budget, surplus tokens are re-distributed to
   * later sections (greedy waterfall).
   */
  build(input: ContextBuildInput): ContextBuildResult {
    const truncations: string[] = [];

    // ---- 1. Compute raw budgets -----------------------------------------
    let sysBudget = this.sectionBudget('systemPrompt');
    let wmBudget = this.sectionBudget('workingMemory');
    let rmBudget = this.sectionBudget('retrievedMemory');
    let tsBudget = this.sectionBudget('toolState');
    const reserveBudget = this.sectionBudget('responseReserve');

    // ---- 2. System prompt -----------------------------------------------
    let systemText = input.systemPrompt;
    const sysTokens = estimateTokens(systemText);

    if (sysTokens > sysBudget) {
      systemText = truncateToTokens(systemText, sysBudget);
      truncations.push(`systemPrompt truncated from ${sysTokens} to ~${sysBudget} tokens`);
    }

    const actualSysTokens = estimateTokens(systemText);
    // Surplus flows into working memory
    const sysSurplus = Math.max(0, sysBudget - actualSysTokens);
    wmBudget += sysSurplus;

    // ---- 3. Working memory + Entity facts --------------------------------
    let workingText = input.workingMemory || '';
    const entityText = this.formatEntityFacts(input.entityFacts);
    if (workingText || entityText) {
      const wmParts: string[] = ['<working_memory>'];
      if (workingText) wmParts.push(workingText);
      if (entityText) wmParts.push(entityText);
      wmParts.push('</working_memory>');
      workingText = wmParts.join('\n');
    }
    const wmTokens = estimateTokens(workingText);

    if (wmTokens > wmBudget) {
      workingText = this.truncateWorkingMemory(workingText, wmBudget);
      truncations.push(`workingMemory truncated from ${wmTokens} to ~${wmBudget} tokens`);
    }

    const actualWmTokens = estimateTokens(workingText);
    const wmSurplus = Math.max(0, wmBudget - actualWmTokens);
    rmBudget += wmSurplus;

    // ---- 4. Retrieved memories ------------------------------------------
    let retrievedText = this.formatRetrievedMemories(
      input.retrievedMemories,
      input.retrievedSkills,
    );
    const rmTokens = estimateTokens(retrievedText);

    if (rmTokens > rmBudget) {
      retrievedText = this.truncateRetrievedMemories(
        input.retrievedMemories,
        input.retrievedSkills,
        rmBudget,
      );
      truncations.push(`retrievedMemory truncated from ${rmTokens} to ~${rmBudget} tokens`);
    }

    const actualRmTokens = estimateTokens(retrievedText);
    const rmSurplus = Math.max(0, rmBudget - actualRmTokens);
    tsBudget += rmSurplus;

    // ---- 5. Tool state --------------------------------------------------
    let toolText = this.formatToolResults(input.toolResults);
    const tsTokens = estimateTokens(toolText);

    if (tsTokens > tsBudget) {
      toolText = this.truncateToolResults(input.toolResults ?? [], tsBudget);
      truncations.push(`toolState truncated from ${tsTokens} to ~${tsBudget} tokens`);
    }

    const actualTsTokens = estimateTokens(toolText);

    // ---- 6. Compose the system message ----------------------------------
    // Combine system prompt + working memory + retrieved memories into the
    // system message to keep the conversation clean.
    const systemParts: string[] = [systemText];
    if (workingText) systemParts.push(workingText);
    if (retrievedText) systemParts.push(retrievedText);

    const fullSystemContent = systemParts.join('\n\n');

    // ---- 7. Assemble messages -------------------------------------------
    const messages: ChatMessage[] = [
      { role: 'system', content: fullSystemContent },
    ];

    // Tool results go as an assistant context message if present
    if (toolText) {
      messages.push({
        role: 'assistant',
        content: toolText,
      });
    }

    // Conversation history (injected between system/tool context and user message).
    // Trim oldest messages if they would exceed the remaining budget.
    let historyTokens = 0;
    if (input.conversationHistory && input.conversationHistory.length > 0) {
      const usedSoFar = actualSysTokens + actualWmTokens + actualRmTokens + actualTsTokens;
      const usableBudget = this.totalBudget - reserveBudget;
      // Reserve 2048 tokens for the user message at minimum
      const historyBudget = Math.max(0, usableBudget - usedSoFar - 2048);

      const trimmedHistory = this.trimConversationHistory(
        input.conversationHistory,
        historyBudget,
      );

      if (trimmedHistory.length < input.conversationHistory.length) {
        truncations.push(
          `conversationHistory trimmed from ${input.conversationHistory.length} to ${trimmedHistory.length} messages`,
        );
      }

      for (const msg of trimmedHistory) {
        const msgTokens = estimateTokens(msg.content);
        historyTokens += msgTokens;
        messages.push(msg);
      }
    }

    // User message (if provided)
    let userTokens = 0;
    if (input.userMessage) {
      userTokens = estimateTokens(input.userMessage);
      messages.push({
        role: 'user',
        content: input.userMessage,
      });
    }

    // ---- 8. Final token accounting --------------------------------------
    const totalUsed = actualSysTokens + actualWmTokens + actualRmTokens + actualTsTokens + historyTokens + userTokens;

    return {
      messages,
      tokenBreakdown: {
        systemPrompt: actualSysTokens,
        workingMemory: actualWmTokens,
        retrievedMemory: actualRmTokens,
        toolState: actualTsTokens,
        conversationHistory: historyTokens,
        userMessage: userTokens,
        total: totalUsed,
        budget: this.totalBudget - reserveBudget,
      },
      truncations,
    };
  }

  // -----------------------------------------------------------------------
  // Formatting helpers
  // -----------------------------------------------------------------------

  private formatRetrievedMemories(
    memories: MemorySearchResult[],
    skills?: Array<{ skill: SkillEntry; similarity: number }>,
  ): string {
    if ((!memories || memories.length === 0) && (!skills || skills.length === 0)) {
      return '';
    }

    const parts: string[] = ['<retrieved_memories>'];

    if (memories && memories.length > 0) {
      for (const m of memories) {
        const score = m.effectiveScore.toFixed(3);
        const type = m.entry.type;
        parts.push(`[${type} score=${score}] ${m.entry.description}`);
        parts.push(m.entry.text);
        parts.push('');
      }
    }

    if (skills && skills.length > 0) {
      parts.push('--- Relevant Skills ---');
      for (const s of skills) {
        parts.push(`[skill sim=${s.similarity.toFixed(3)}] ${s.skill.name}`);
        parts.push(`  When: ${s.skill.whenToUse}`);
        parts.push(`  Steps: ${s.skill.steps.join(' → ')}`);
        if (s.skill.example) parts.push(`  Example: ${s.skill.example}`);
        parts.push('');
      }
    }

    parts.push('</retrieved_memories>');
    return parts.join('\n');
  }

  private formatToolResults(results?: ToolResult[]): string {
    if (!results || results.length === 0) return '';

    const parts: string[] = ['<tool_results>'];
    for (const r of results) {
      const age = this.formatAge(r.timestamp);
      parts.push(`[${r.name} ${age}]`);
      parts.push(r.output);
      parts.push('');
    }
    parts.push('</tool_results>');
    return parts.join('\n');
  }

  private formatAge(timestamp: number): string {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  }

  // -----------------------------------------------------------------------
  // Entity fact formatting
  // -----------------------------------------------------------------------

  private formatEntityFacts(facts?: EntityFact[]): string {
    if (!facts || facts.length === 0) return '';

    const lines: string[] = ['--- Entity Facts ---'];
    for (const f of facts) {
      const conf = f.confidence >= 0.9 ? '' : ` (conf=${f.confidence.toFixed(2)})`;
      lines.push(`• ${f.subject} ${f.predicate} ${f.object}${conf}`);
    }
    return lines.join('\n');
  }

  // -----------------------------------------------------------------------
  // Conversation history trimming
  // -----------------------------------------------------------------------

  /**
   * Trim conversation history to fit within `maxTokens`.
   * Keeps the most recent messages, dropping oldest first.
   * When a message is large (>1024 tokens), applies progressive summarization
   * to compress it rather than dropping entirely.
   */
  private trimConversationHistory(
    history: ChatMessage[],
    maxTokens: number,
  ): ChatMessage[] {
    if (maxTokens <= 0) return [];

    // First pass: count total tokens
    const perMsg = history.map(m => estimateTokens(m.content));
    const totalHistoryTokens = perMsg.reduce((a, b) => a + b, 0);

    if (totalHistoryTokens <= maxTokens) return [...history];

    // Second pass: keep from the end (most recent), drop from the start (oldest)
    const kept: ChatMessage[] = [];
    let tokens = 0;

    for (let i = history.length - 1; i >= 0; i--) {
      const msgTokens = perMsg[i];
      if (tokens + msgTokens <= maxTokens) {
        kept.unshift(history[i]);
        tokens += msgTokens;
      } else {
        // Progressive summarization: if there's remaining budget (>256 tokens),
        // try to summarize this message rather than dropping it entirely
        const remaining = maxTokens - tokens;
        if (remaining > 256) {
          const summarized = this.progressiveSummarize(history[i], remaining);
          kept.unshift(summarized);
          tokens += estimateTokens(summarized.content);
        }
        // Drop all older messages
        break;
      }
    }

    return kept;
  }

  /**
   * Progressive summarization: compress a single message to fit within a
   * token budget. Uses a multi-stage approach:
   *   1. If the message has structured sections, keep headings + first lines
   *   2. Otherwise, truncate to budget with an elision marker
   *
   * Note: True LLM-based summarization would require an async call and is
   * deferred to the agent-loop level. Here we do structural summarization.
   */
  private progressiveSummarize(msg: ChatMessage, maxTokens: number): ChatMessage {
    const lines = msg.content.split('\n');
    const summaryParts: string[] = [`[summarized ${msg.role} message]`];
    let tokens = estimateTokens(summaryParts[0]);

    for (const line of lines) {
      // Prefer keeping headings, markers, short lines
      const isHeading = /^#{1,6} /.test(line) || /^[A-Z_]+:/.test(line) || /^---/.test(line);
      const isShort = line.length < 120;

      if (isHeading || isShort) {
        const lt = estimateTokens(line);
        if (tokens + lt > maxTokens) break;
        summaryParts.push(line);
        tokens += lt;
      }
    }

    // If structural summarization didn't help much, fall back to truncation
    if (summaryParts.length <= 1) {
      return {
        role: msg.role,
        content: truncateToTokens(msg.content, maxTokens),
      };
    }

    return {
      role: msg.role,
      content: summaryParts.join('\n'),
    };
  }

  // -----------------------------------------------------------------------
  // Truncation strategies
  // -----------------------------------------------------------------------

  /**
   * Truncate working memory: drop oldest entries (bottom of the string)
   * since WorkingMemory.getContext() returns newest-first.
   */
  private truncateWorkingMemory(text: string, maxTokens: number): string {
    return truncateToTokens(text, maxTokens);
  }

  /**
   * Truncate retrieved memories: drop lowest-scoring entries first.
   * Memories are already sorted by effectiveScore descending from recall().
   */
  private truncateRetrievedMemories(
    memories: MemorySearchResult[],
    skills: Array<{ skill: SkillEntry; similarity: number }> | undefined,
    maxTokens: number,
  ): string {
    // Keep adding memories until we hit the budget.
    // Memories come in effectiveScore-descending order — keep the best.
    const parts: string[] = ['<retrieved_memories>'];
    let tokens = estimateTokens('<retrieved_memories>\n</retrieved_memories>');

    if (memories) {
      for (const m of memories) {
        const score = m.effectiveScore.toFixed(3);
        const type = m.entry.type;
        const entry = `[${type} score=${score}] ${m.entry.description}\n${m.entry.text}\n`;
        const entryTokens = estimateTokens(entry);

        if (tokens + entryTokens > maxTokens) break;
        parts.push(entry);
        tokens += entryTokens;
      }
    }

    if (skills && skills.length > 0) {
      const skillHeader = '--- Relevant Skills ---\n';
      const skillHeaderTokens = estimateTokens(skillHeader);
      if (tokens + skillHeaderTokens < maxTokens) {
        parts.push(skillHeader);
        tokens += skillHeaderTokens;

        for (const s of skills) {
          const entry = `[skill sim=${s.similarity.toFixed(3)}] ${s.skill.name}\n  When: ${s.skill.whenToUse}\n  Steps: ${s.skill.steps.join(' → ')}\n`;
          const entryTokens = estimateTokens(entry);

          if (tokens + entryTokens > maxTokens) break;
          parts.push(entry);
          tokens += entryTokens;
        }
      }
    }

    parts.push('</retrieved_memories>');
    return parts.join('\n');
  }

  /**
   * Truncate tool results: drop oldest first (they are ordered oldest-first).
   * This is the primary eviction strategy per the spec.
   */
  private truncateToolResults(results: ToolResult[], maxTokens: number): string {
    if (results.length === 0) return '';

    // Try dropping oldest results one at a time until we fit
    let startIdx = 0;
    while (startIdx < results.length) {
      const remaining = results.slice(startIdx);
      const text = this.formatToolResults(remaining);
      if (estimateTokens(text) <= maxTokens) return text;
      startIdx++;
    }

    // Even a single result is too big — truncate its output
    if (results.length > 0) {
      const last = results[results.length - 1];
      const header = `<tool_results>\n[${last.name} ${this.formatAge(last.timestamp)}]\n`;
      const footer = '\n</tool_results>';
      const overhead = estimateTokens(header + footer);
      const contentBudget = Math.max(0, maxTokens - overhead);
      const truncatedOutput = truncateToTokens(last.output, contentBudget);
      return header + truncatedOutput + footer;
    }

    return '';
  }
}

// ---------------------------------------------------------------------------
// High-level API — matches spec: build(task, memoryManager, conversationHistory, toolState)
// ---------------------------------------------------------------------------

// Dynamic import type for MemoryManager to avoid circular deps at runtime.
// The actual import is deferred to method invocation.
type MemoryManagerLike = {
  recall(query: string, topK?: number): Promise<{
    working: string;
    archival: MemorySearchResult[];
    skills: Array<{ skill: SkillEntry; similarity: number }>;
  }>;
  getActiveFacts(): EntityFact[];
  getWorkingContext(): string;
};

/**
 * High-level convenience: assemble context from a task + MemoryManager.
 *
 * Signature matches the spec:
 *   build(task, memoryManager, conversationHistory, toolState) → Promise<ChatMessage[]>
 *
 * This is the primary entry point for the agent-loop.
 */
export async function buildContext(
  task: string,
  memoryManager: MemoryManagerLike,
  conversationHistory: ChatMessage[],
  toolState: ToolResult[],
  opts?: {
    systemPrompt?: string;
    totalContextTokens?: number;
    retrievalTopK?: number;
  },
): Promise<ContextBuildResult> {
  const builder = getContextBuilder(opts?.totalContextTokens ?? 128_000);

  // Retrieve memories relevant to the task
  const topK = opts?.retrievalTopK ?? config.memory.retrievalTopK;
  const recallResult = await memoryManager.recall(task, topK);

  // Get entity facts
  const entityFacts = memoryManager.getActiveFacts();

  // Default system prompt when none provided
  const systemPrompt = opts?.systemPrompt ?? [
    'You are MaxCode, an expert coding agent.',
    `Current task: ${task}`,
    'Use the provided working memory, retrieved memories, and entity facts to inform your actions.',
    'When you need to act, output a JSON tool call block.',
  ].join('\n');

  return builder.build({
    systemPrompt,
    workingMemory: recallResult.working,
    retrievedMemories: recallResult.archival,
    retrievedSkills: recallResult.skills,
    entityFacts,
    conversationHistory,
    toolResults: toolState,
    userMessage: task,
  });
}

// ---------------------------------------------------------------------------
// Singleton convenience
// ---------------------------------------------------------------------------

let _builder: ContextBuilder | null = null;

/**
 * Get or create a singleton ContextBuilder with default settings.
 */
export function getContextBuilder(totalTokens: number = 128_000): ContextBuilder {
  if (!_builder) _builder = new ContextBuilder(totalTokens);
  return _builder;
}
