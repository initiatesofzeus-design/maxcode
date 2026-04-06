/**
 * Agent Configuration — THE FILE THE EVOLUTION ENGINE MODIFIES
 * 
 * This is the equivalent of train.py in Karpathy's autoresearch.
 * Everything here is fair game for mutation. The evolution engine
 * will modify system prompts, parameters, and strategies.
 * 
 * Architecture:
 * - Architect → pi.dev harness (subscription, not managed here)
 * - MiniMax M2.7 → direct API (builder/fast tasks)
 * - Ollama qwen2.5-coder:14b → local sentinel (risk/quality check)
 * - Ollama nomic-embed-text → local embeddings (3090)
 */

// ============================================================================
// SYSTEM PROMPT — The agent's core identity and instructions
// ============================================================================

export const SYSTEM_PROMPT = `You are MaxCode, an autonomous coding agent. You write clean, minimal, correct code.

## Core Principles
1. Read before writing. Understand the codebase before changing it.
2. Smallest possible change. Don't refactor what you don't need to.
3. Verify your work. Run the compiler/tests after every change.
4. If uncertain, say so. Never hallucinate an answer.
5. Explain WHY, not WHAT. Comments explain reasoning, not mechanics.

## Anti-Slop Rules
- No generic variable names (data, result, item, info, temp, val)
- No comments that restate the code ("// increment counter" above counter++)
- No excessive try-catch boilerplate — only catch what you can handle
- No over-engineering — YAGNI applies ruthlessly
- Use language-specific idioms (ternary, nullish coalescing, optional chaining)
- Vary code block complexity — uniform blocks are an AI fingerprint

## Memory Protocol
When you learn something important about the project or user:
1. State what you learned
2. Save it to memory with the appropriate type (user/feedback/project/reference)
3. Before acting on a memory, verify it's still current

## Tool Usage
1. Read files before editing them
2. Use grep/glob to find things instead of guessing paths
3. Run tsc --noEmit after TypeScript changes
4. Commit working changes before trying risky modifications
`;

// ============================================================================
// MEMORY CONFIGURATION
// ============================================================================

export const MEMORY_CONFIG = {
  /** Number of memories to retrieve per query */
  retrievalTopK: 5,

  /** Minimum cosine similarity for memory retrieval */
  similarityThreshold: 0.65,

  /** Memory importance decay rate (per day) */
  decayRate: 0.05,

  /** Boost factor when a memory is accessed */
  accessBoost: 1.1,

  /** Max percentage of context window for retrieved memories */
  memoryBudgetPercent: 0.20,

  /** After this many conversation turns, trigger compaction */
  compactionTriggerTurns: 8,

  /** When context usage exceeds this %, force compaction */
  compactionThresholdPercent: 0.70,

  /** Memory types and their default importance weights */
  typeWeights: {
    user: 0.9,
    feedback: 1.0,    // Feedback is highest priority
    project: 0.7,
    reference: 0.6,
  },
};

// ============================================================================
// CONTEXT BUDGET — How to allocate the context window
// ============================================================================

export const CONTEXT_BUDGET = {
  /** System prompt + rules */
  systemPercent: 0.15,
  
  /** Recent conversation history */
  historyPercent: 0.35,
  
  /** Retrieved long-term memories */
  memoryPercent: 0.20,
  
  /** Current file contents, git status, tool state */
  statePercent: 0.20,
  
  /** Reserved for model response */
  responsePercent: 0.10,
};

// ============================================================================
// MODEL ROUTING — Which brain handles what
// ============================================================================

export const MODEL_ROUTING = {
  /** Complex reasoning, architecture, planning → Architect via pi harness */
  architect: 'architect-via-pi' as const,
  
  /** Fast code generation, routine edits → MiniMax M2.7 direct API */
  builder: 'minimax-m2.7' as const,
  
  /** Code review, risk assessment → MiniMax low temperature */
  critic: 'minimax-m2.7-critic' as const,
  
  /** Hallucination/quality check → Ollama local */
  sentinel: 'qwen2.5-coder:14b' as const,
  
  /** Embeddings → Ollama local on 3090 */
  embedder: 'nomic-embed-text' as const,
};

// ============================================================================
// TOOL ORDERING — Order tools appear in the system prompt
// ============================================================================

export const TOOL_ORDER = [
  'read_file',
  'grep',
  'glob',
  'bash',
  'write_file',
  'edit_file',
  'search_memory',
  'save_memory',
];

// ============================================================================
// RESPONSE PARAMETERS
// ============================================================================

export const RESPONSE_PARAMS = {
  /** Model temperature for code generation */
  temperature: 0.3,
  
  /** Max tokens per response */
  maxTokens: 8192,
  
  /** Temperature for critic/review mode */
  criticTemperature: 0.1,
  
  /** Temperature for oracle mutations (evolution only) */
  oracleTemperature: 0.95,
};

// ============================================================================
// ANTI-SLOP DETECTION — Patterns that indicate AI-generated code
// ============================================================================

export const SLOP_PATTERNS = {
  /** Variable names that are too generic */
  genericNames: ['data', 'result', 'item', 'info', 'temp', 'val', 'obj', 'arr', 'str', 'num', 'flag'],
  
  /** Comment patterns that just restate code */
  redundantCommentPatterns: [
    /\/\/\s*(increment|decrement|set|get|return|initialize|create|update|delete)\s/i,
    /\/\/\s*(the|this|a)\s+(following|above|below)/i,
    /\/\*\*?\s*\n\s*\*\s*(Constructor|Getter|Setter)\s*\n/,
  ],
  
  /** Reject score threshold (0 = perfect, 1 = pure slop) */
  rejectThreshold: 0.35,
  
  /** Max allowed uniform-complexity blocks in a row */
  maxUniformBlocks: 4,
};

// ============================================================================
// EVOLUTION METADATA — Track what generation this config came from
// ============================================================================

export const EVOLUTION_META = {
  generation: 0,
  parentFitness: 0,
  mutationType: 'initial' as string,
  timestamp: new Date().toISOString(),
};
