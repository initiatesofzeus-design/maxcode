/**
 * Core Agent Types — shared across agent-loop, tool-executor, context-builder
 *
 * Re-exports ChatMessage and BrainRole to keep a single import source
 * for downstream consumers. All agent pipeline types live here.
 */

import type { ChatMessage } from './minimax-client.js';
import type { BrainRole } from './llm-router.js';

// Re-export so consumers can `import { ChatMessage, BrainRole } from './types.js'`
export type { ChatMessage, BrainRole };

// ---------------------------------------------------------------------------
// Tool System
// ---------------------------------------------------------------------------

/** JSON-Schema-style parameter descriptor for a single tool parameter */
export interface ToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required: boolean;
  default?: unknown;
}

/** Full definition of a tool the agent can invoke */
export interface ToolDefinition {
  /** Canonical name matching TOOL_ORDER (e.g. 'read_file', 'bash') */
  name: string;

  /** One-line description shown to the LLM */
  description: string;

  /** Ordered parameter list — used to build the LLM-facing schema */
  parameters: ToolParameter[];

  /** Execute the tool. Receives a name→value map, returns raw output string. */
  execute: (args: Record<string, unknown>) => Promise<string>;

  /** Per-tool timeout in ms. Prevents runaway bash commands etc. */
  timeoutMs: number;
}

/** Result of executing a single tool call */
export interface ToolResult {
  toolName: string;
  success: boolean;
  /** Stdout / returned content when success=true */
  output: string;
  /** Error message when success=false */
  error?: string;
  /** Wall-clock execution time */
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Agent Reasoning
// ---------------------------------------------------------------------------

/** A tool call the LLM wants to make (parsed from model output) */
export interface AgentAction {
  /** Tool to invoke */
  tool: string;
  /** Arguments keyed by parameter name */
  args: Record<string, unknown>;
  /** Optional reasoning the model emitted before the tool call */
  reasoning?: string;
}

/**
 * One iteration of the observe → think → act → evaluate loop.
 *
 * Mirrors the ReAct pattern: observation feeds thought, thought
 * produces action, action yields result.
 */
export interface AgentStep {
  /** Zero-based iteration index */
  iteration: number;

  /** What the agent observed (tool output, user message, env state) */
  observation: string;

  /** Chain-of-thought reasoning */
  thought: string;

  /** The tool call decided upon (null when the agent stops) */
  action: AgentAction | null;

  /** Outcome of executing the action */
  result: ToolResult | null;

  /** Timestamp (ISO 8601) */
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Task & Validation
// ---------------------------------------------------------------------------

/** Validation criteria for deciding if a task completed successfully */
export interface ValidationConfig {
  /** Command to run for verification (e.g. 'tsc --noEmit') */
  command?: string;
  /** Regex patterns that MUST appear in the final output */
  requiredPatterns?: string[];
  /** Regex patterns that must NOT appear */
  forbiddenPatterns?: string[];
  /** Custom async validator — returns a ValidationResult */
  custom?: (state: AgentState) => Promise<ValidationResult>;
}

/** Outcome of validating a completed (or failed) task */
export interface ValidationResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
}

/** A discrete unit of work the agent must accomplish */
export interface AgentTask {
  /** Human-readable goal statement */
  goal: string;

  /** Hard ceiling on reasoning iterations */
  maxIterations: number;

  /** Optional validation to run after the agent signals done */
  validation?: ValidationConfig;

  /** Extra context injected into the system prompt for this task */
  contextHints?: string[];

  /** Which brain should drive this task (defaults to 'builder') */
  preferredRole?: BrainRole;
}

// ---------------------------------------------------------------------------
// Agent Runtime State
// ---------------------------------------------------------------------------

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'awaiting_tool'
  | 'completed'
  | 'failed'
  | 'max_iterations';

/** Mutable runtime state of the agent loop */
export interface AgentState {
  /** The task being executed */
  task: AgentTask;

  /** Ordered log of every step taken */
  steps: AgentStep[];

  /** Current lifecycle status */
  status: AgentStatus;

  /** Current iteration (=== steps.length while running) */
  iteration: number;

  /** Accumulated message history sent to the LLM */
  messages: ChatMessage[];

  /** When the task started (ISO 8601) */
  startedAt: string;

  /** When the task ended (ISO 8601, set on completion/failure) */
  endedAt?: string;

  /** Total tokens consumed across all LLM calls */
  totalTokensUsed: number;
}
