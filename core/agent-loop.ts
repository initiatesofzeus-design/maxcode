/**
 * Agent Loop — The main observe → think → act → validate cycle
 *
 * Implements the core ReAct pattern with THE RATCHET:
 *   1. Build context (via ContextBuilder)
 *   2. Call LLM (role='builder' via LLMRouter)
 *   3. Parse tool calls from response (JSON {tool, args} or {done, summary})
 *   4. Execute via ToolExecutor
 *   5. Validate — if write_file/edit_file, run `tsc --noEmit` (and optionally
 *      `npm test`); on failure revert the file and feed error back to LLM
 *   6. Store step in working memory
 *   7. Check completion → repeat or exit
 *
 * After completion, successful steps are fed to memoryManager.learnSkill().
 */

import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import { resolve } from 'path';
import { config } from './config.js';
import { getRouter, type LLMRouter } from './llm-router.js';
import { ToolExecutor, getToolExecutor } from './tool-executor.js';
import {
  ContextBuilder,
  buildContext,
  type ToolResult as ContextToolResult,
} from './context-builder.js';
import { MemoryManager } from '../memory/index.js';
import type {
  AgentTask,
  AgentState,
  AgentStep,
  AgentAction,
  AgentStatus,
  ChatMessage,
  ToolResult,
  ValidationConfig,
  ValidationResult,
} from './types.js';

// ---------------------------------------------------------------------------
// Agent Result — returned by run()
// ---------------------------------------------------------------------------

/** Options for a single run() invocation */
export interface AgentLoopOptions {
  /** Override the system prompt */
  systemPrompt?: string;
  /** Run a test command after file writes (in addition to tsc) */
  testCommand?: string;
  /** Disable the ratchet validation entirely (useful for non-TS tasks) */
  disableRatchet?: boolean;
  /** Maximum retries per step when ratchet fails */
  maxRetriesPerStep?: number;
  /** Callback invoked after each step completes */
  onStep?: (step: AgentStep, state: AgentState) => void;
  /** Which brain role to use (default: 'builder') */
  role?: import('./llm-router.js').BrainRole;
}

/** Final result of an agent loop execution */
export interface AgentResult {
  /** Whether the task completed successfully */
  success: boolean;
  /** Summary of what was accomplished (from LLM or generated) */
  summary: string;
  /** All steps taken during execution */
  steps: AgentStep[];
  /** Final agent status */
  status: AgentStatus;
  /** Total tokens consumed across all LLM calls */
  totalTokensUsed: number;
  /** Total wall-clock time in ms */
  durationMs: number;
  /** Validation result (if validation was configured) */
  validation?: ValidationResult;
}

// ---------------------------------------------------------------------------
// Response parsing types
// ---------------------------------------------------------------------------

/** Parsed LLM response — either a tool call or a completion signal */
interface ParsedToolCall {
  kind: 'tool_call';
  action: AgentAction;
}

interface ParsedDone {
  kind: 'done';
  summary: string;
}

interface ParsedError {
  kind: 'parse_error';
  rawContent: string;
  error: string;
}

type ParsedResponse = ParsedToolCall | ParsedDone | ParsedError;

// ---------------------------------------------------------------------------
// File backup for THE RATCHET
// ---------------------------------------------------------------------------

interface FileBackup {
  path: string;
  absolutePath: string;
  existed: boolean;
  content: string | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MAX_ITERATIONS = 20;
const MAX_CONSECUTIVE_ERRORS = 5;
const RATCHET_TOOLS = new Set(['write_file', 'edit_file']);

// ---------------------------------------------------------------------------
// AgentLoop
// ---------------------------------------------------------------------------

export class AgentLoop {
  private router: LLMRouter;
  private executor: ToolExecutor;
  private contextBuilder: ContextBuilder;
  private memoryManager: MemoryManager;
  private memoryInitialized = false;

  constructor(opts?: {
    router?: LLMRouter;
    executor?: ToolExecutor;
    contextBuilder?: ContextBuilder;
    memoryManager?: MemoryManager;
  }) {
    this.router = opts?.router ?? getRouter();
    this.executor = opts?.executor ?? getToolExecutor();
    this.contextBuilder = opts?.contextBuilder ?? new ContextBuilder();
    this.memoryManager = opts?.memoryManager ?? new MemoryManager();
  }

  // -----------------------------------------------------------------------
  // Main entry point
  // -----------------------------------------------------------------------

  /**
   * Run the agent loop on the given task.
   *
   * Returns an AgentResult with all steps, final status, and optional
   * validation outcome.
   */
  async run(task: AgentTask, options?: AgentLoopOptions): Promise<AgentResult> {
    const startTime = Date.now();

    // Initialize memory
    await this.ensureMemoryInit();

    // Build initial state
    const state: AgentState = {
      task,
      steps: [],
      status: 'running',
      iteration: 0,
      messages: [],
      startedAt: new Date().toISOString(),
      totalTokensUsed: 0,
    };

    const maxIter = task.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    let consecutiveErrors = 0;
    let doneSummary: string | undefined;

    // ---- Main loop -------------------------------------------------------
    while (state.iteration < maxIter && state.status === 'running') {
      const step = await this.executeIteration(state, options);
      state.steps.push(step);
      state.iteration++;

      // Invoke onStep callback if provided
      options?.onStep?.(step, state);

      // Store step in working memory for future context
      await this.storeStepInMemory(step);

      // Track consecutive errors
      if (step.result && !step.result.success) {
        consecutiveErrors++;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          state.status = 'failed';
          doneSummary = `Failed: ${MAX_CONSECUTIVE_ERRORS} consecutive tool errors. Last error: ${step.result.error ?? 'unknown'}`;
          break;
        }
      } else {
        consecutiveErrors = 0;
      }

      // Check if LLM signaled completion
      if (step.action === null) {
        // The LLM indicated it's done
        doneSummary = step.thought;
        state.status = 'completed';
        break;
      }
    }

    // If we ran out of iterations
    if (state.status === 'running') {
      state.status = 'max_iterations';
      doneSummary = doneSummary ?? `Reached maximum iterations (${maxIter}).`;
    }

    state.endedAt = new Date().toISOString();

    // ---- Post-completion validation --------------------------------------
    let validation: ValidationResult | undefined;
    if (task.validation && state.status === 'completed') {
      validation = await this.runValidation(task.validation, state);
      if (!validation.passed) {
        state.status = 'failed';
      }
    }

    // ---- Skill learning --------------------------------------------------
    const successSteps = state.steps
      .filter(s => s.result?.success)
      .map(s => {
        const action = s.action;
        if (!action) return s.thought;
        return `${action.tool}(${JSON.stringify(action.args)}) → ${s.result?.output?.slice(0, 200) ?? ''}`;
      });

    if (state.status === 'completed' && successSteps.length > 0) {
      try {
        await this.memoryManager.learnSkill(task.goal, successSteps, 'success');
      } catch {
        // Skill learning is best-effort; don't fail the task
      }
    } else if (state.status === 'failed' && successSteps.length > 0) {
      try {
        await this.memoryManager.learnSkill(task.goal, successSteps, 'failure');
      } catch {
        // Best-effort
      }
    }

    // ---- Compose result --------------------------------------------------
    return {
      success: state.status === 'completed',
      summary: doneSummary ?? this.generateSummary(state),
      steps: state.steps,
      status: state.status,
      totalTokensUsed: state.totalTokensUsed,
      durationMs: Date.now() - startTime,
      validation,
    };
  }

  // -----------------------------------------------------------------------
  // Single iteration
  // -----------------------------------------------------------------------

  /**
   * Execute one iteration of observe → think → act → validate.
   */
  private async executeIteration(state: AgentState, options?: AgentLoopOptions): Promise<AgentStep> {
    const timestamp = new Date().toISOString();
    const iteration = state.iteration;

    // ---- 1. OBSERVE: Build context --------------------------------------
    const observation = this.buildObservation(state);

    // Gather conversation history from previous steps
    const conversationHistory = this.buildConversationHistory(state);

    // Gather tool results from recent steps
    const toolState = this.buildToolState(state);

    // Build system prompt with tool definitions
    const systemPrompt = options?.systemPrompt ?? this.buildSystemPrompt(state.task);

    // Build context via ContextBuilder
    const contextResult = await buildContext(
      state.task.goal,
      this.memoryManager,
      conversationHistory,
      toolState,
      { systemPrompt },
    );

    state.totalTokensUsed += contextResult.tokenBreakdown.total;
    const messages = contextResult.messages;

    // Ensure the last message is a user message with the current observation
    if (observation) {
      messages.push({ role: 'user', content: observation });
    }

    state.messages = messages;

    // ---- 2. THINK: Call LLM ---------------------------------------------
    let llmContent: string;
    try {
      const response = await this.router.route({
        role: options?.role ?? state.task.preferredRole ?? 'builder',
        messages,
        temperature: 0.7,
        maxTokens: 8192,
      });
      llmContent = response.content;
      state.totalTokensUsed += response.tokensUsed ?? 0;
    } catch (err) {
      // LLM call failed — return an error step
      return {
        iteration,
        observation,
        thought: `LLM call failed: ${err instanceof Error ? err.message : String(err)}`,
        action: null,
        result: {
          toolName: 'llm_call',
          success: false,
          output: '',
          error: err instanceof Error ? err.message : String(err),
          durationMs: 0,
        },
        timestamp,
      };
    }

    // ---- 3. ACT: Parse response & execute tool --------------------------
    const parsed = this.parseResponse(llmContent);

    if (parsed.kind === 'done') {
      return {
        iteration,
        observation,
        thought: parsed.summary,
        action: null,
        result: null,
        timestamp,
      };
    }

    if (parsed.kind === 'parse_error') {
      // Feed the parse error back so the LLM can try again
      const errorMsg = `Could not parse your response as a valid tool call or completion signal. ` +
        `Expected JSON: {"tool": "name", "args": {...}} or {"done": true, "summary": "..."}. ` +
        `Parse error: ${parsed.error}`;

      return {
        iteration,
        observation,
        thought: llmContent,
        action: null,
        result: {
          toolName: 'response_parse',
          success: false,
          output: '',
          error: errorMsg,
          durationMs: 0,
        },
        timestamp,
      };
    }

    // parsed.kind === 'tool_call'
    const action = parsed.action;

    // Take a file backup before executing ratchet-relevant tools
    const ratchetEnabled = !options?.disableRatchet;
    let backup: FileBackup | null = null;
    if (ratchetEnabled && RATCHET_TOOLS.has(action.tool) && typeof action.args.path === 'string') {
      backup = this.backupFile(action.args.path as string);
    }

    // Execute the tool
    const toolResult = await this.executor.execute(action.tool, action.args);

    // ---- 4. VALIDATE (THE RATCHET) --------------------------------------
    if (toolResult.success && backup && ratchetEnabled && RATCHET_TOOLS.has(action.tool)) {
      const ratchetResult = await this.applyRatchet(action, backup, state.task, options?.testCommand);

      if (!ratchetResult.passed) {
        const maxRetries = options?.maxRetriesPerStep ?? 0;
        let retried = false;

        // Attempt retries: revert, feed error to LLM, get corrected action
        for (let retry = 0; retry < maxRetries; retry++) {
          this.restoreBackup(backup);

          // Feed the validation error into conversation so LLM can fix it
          const retryMsg = [
            `⚠️ RATCHET FAILED (retry ${retry + 1}/${maxRetries}) — change to ${action.args.path} was reverted.`,
            ...ratchetResult.errors,
            'Fix the issues above and try again.',
          ].join('\n');

          state.messages.push({ role: 'user', content: retryMsg });

          // Get corrected action from LLM
          try {
            const retryResponse = await this.router.route({
              role: options?.role ?? state.task.preferredRole ?? 'builder',
              messages: state.messages,
              temperature: 0.2, // Lower temp for corrections
              maxTokens: 8192,
            });
            state.totalTokensUsed += retryResponse.tokensUsed ?? 0;

            const retryParsed = this.parseResponse(retryResponse.content);
            if (retryParsed.kind === 'tool_call' && RATCHET_TOOLS.has(retryParsed.action.tool)) {
              // Re-backup and execute the corrected action
              if (typeof retryParsed.action.args.path === 'string') {
                backup = this.backupFile(retryParsed.action.args.path);
              }
              const retryResult = await this.executor.execute(retryParsed.action.tool, retryParsed.action.args);
              if (retryResult.success) {
                const retryValidation = await this.applyRatchet(retryParsed.action, backup!, state.task, options?.testCommand);
                if (retryValidation.passed) {
                  // Success on retry — update the toolResult and action
                  toolResult.success = retryResult.success;
                  toolResult.output = retryResult.output;
                  toolResult.error = undefined;
                  action.tool = retryParsed.action.tool;
                  action.args = retryParsed.action.args;
                  retried = true;
                  break;
                }
              }
            }
          } catch {
            // LLM retry failed — continue to next retry or give up
          }
        }

        if (!retried) {
          // All retries exhausted — revert the file
          this.restoreBackup(backup);
          toolResult.success = false;
          toolResult.error = `RATCHET FAILED — change reverted.\n${ratchetResult.errors.join('\n')}`;
          toolResult.output = `File ${action.args.path} was reverted. Fix the following issues:\n` +
            ratchetResult.errors.join('\n');
        }
      }
    }

    return {
      iteration,
      observation,
      thought: action.reasoning ?? (llmContent.split(/\{/)[0].trim() || '(no reasoning)'),
      action,
      result: toolResult,
      timestamp,
    };
  }

  // -----------------------------------------------------------------------
  // LLM Response Parsing
  // -----------------------------------------------------------------------

  /**
   * Parse the LLM response to extract a tool call or completion signal.
   *
   * Supported formats:
   *   - JSON block:  ```json\n{...}\n```
   *   - Inline JSON: {"tool": ..., "args": ...}
   *   - Completion:  {"done": true, "summary": "..."}
   */
  private parseResponse(content: string): ParsedResponse {
    // Try to extract JSON from the response
    const jsonBlocks = this.extractJson(content);

    for (const jsonStr of jsonBlocks) {
      try {
        const parsed = JSON.parse(jsonStr);

        // Check for completion signal
        if (parsed.done === true) {
          return {
            kind: 'done',
            summary: parsed.summary ?? parsed.message ?? 'Task completed.',
          };
        }

        // Check for tool call
        if (typeof parsed.tool === 'string') {
          return {
            kind: 'tool_call',
            action: {
              tool: parsed.tool,
              args: (parsed.args && typeof parsed.args === 'object') ? parsed.args : {},
              reasoning: parsed.reasoning ?? undefined,
            },
          };
        }
      } catch {
        // Not valid JSON — try the next candidate
        continue;
      }
    }

    // No valid JSON found
    return {
      kind: 'parse_error',
      rawContent: content,
      error: 'No valid JSON tool call or completion signal found in the response.',
    };
  }

  /**
   * Extract potential JSON strings from LLM output.
   * Handles fenced code blocks (```json ... ```) and bare JSON objects.
   */
  private extractJson(content: string): string[] {
    const candidates: string[] = [];

    // 1. Fenced code blocks (```json ... ``` or ``` ... ```)
    const fencedRegex = /```(?:json)?\s*\n?([\s\S]*?)\n?```/g;
    let match: RegExpExecArray | null;
    while ((match = fencedRegex.exec(content)) !== null) {
      const block = match[1].trim();
      if (block.startsWith('{') || block.startsWith('[')) {
        candidates.push(block);
      }
    }

    // 2. Bare JSON objects — find { ... } patterns at the top level
    //    Use a simple brace-matching approach
    const bareObjects = this.extractBraceBlocks(content);
    for (const obj of bareObjects) {
      // Avoid duplicates from fenced blocks
      if (!candidates.includes(obj)) {
        candidates.push(obj);
      }
    }

    return candidates;
  }

  /**
   * Extract top-level { ... } blocks from text using brace counting.
   */
  private extractBraceBlocks(text: string): string[] {
    const blocks: string[] = [];
    let depth = 0;
    let start = -1;
    let inString = false;
    let escapeNext = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (escapeNext) {
        escapeNext = false;
        continue;
      }

      if (ch === '\\' && inString) {
        escapeNext = true;
        continue;
      }

      if (ch === '"') {
        inString = !inString;
        continue;
      }

      if (inString) continue;

      if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0 && start !== -1) {
          blocks.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }

    return blocks;
  }

  // -----------------------------------------------------------------------
  // THE RATCHET — validation after file mutations
  // -----------------------------------------------------------------------

  /**
   * Run the ratchet validation: `tsc --noEmit` and optionally task-level
   * validation command.
   *
   * Returns a ValidationResult indicating pass/fail.
   */
  private async applyRatchet(
    action: AgentAction,
    _backup: FileBackup,
    task: AgentTask,
    testCommand?: string,
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // 1. TypeScript type check (always for .ts/.tsx files)
    const filePath = action.args.path as string;
    const isTsFile = /\.(ts|tsx)$/.test(filePath);

    if (isTsFile) {
      const tscResult = await this.executor.execute('bash', {
        command: 'npx tsc --noEmit 2>&1',
        timeout: 60,
      });

      if (!tscResult.success) {
        errors.push(`tsc --noEmit failed:\n${tscResult.error ?? tscResult.output}`);
      } else if (tscResult.output && tscResult.output.includes('error TS')) {
        // tsc sometimes exits 0 but prints errors (shouldn't happen, but be safe)
        errors.push(`TypeScript errors:\n${tscResult.output}`);
      }
    }

    // 2. Extra test command from AgentLoopOptions (e.g., `npm test`)
    if (testCommand && errors.length === 0) {
      const testResult = await this.executor.execute('bash', {
        command: testCommand,
        timeout: 120,
      });

      if (!testResult.success) {
        errors.push(`Test command \`${testCommand}\` failed:\n${testResult.error ?? testResult.output}`);
      }
    }

    // 3. Task-level validation command (e.g., from task.validation.command)
    if (task.validation?.command && task.validation.command !== testCommand && errors.length === 0) {
      const cmdResult = await this.executor.execute('bash', {
        command: task.validation.command,
        timeout: 120,
      });

      if (!cmdResult.success) {
        errors.push(`Validation command \`${task.validation.command}\` failed:\n${cmdResult.error ?? cmdResult.output}`);
      }
    }

    // 4. Pattern checks from validation config
    if (task.validation && errors.length === 0) {
      if (task.validation.requiredPatterns) {
        for (const pattern of task.validation.requiredPatterns) {
          const regex = new RegExp(pattern);
          // Read the file and check for the pattern
          try {
            const absPath = resolve(config.projectRoot, filePath);
            const fileContent = readFileSync(absPath, 'utf-8');
            if (!regex.test(fileContent)) {
              errors.push(`Required pattern not found: ${pattern}`);
            }
          } catch {
            warnings.push(`Could not read file to check pattern: ${pattern}`);
          }
        }
      }

      if (task.validation.forbiddenPatterns) {
        for (const pattern of task.validation.forbiddenPatterns) {
          const regex = new RegExp(pattern);
          try {
            const absPath = resolve(config.projectRoot, filePath);
            const fileContent = readFileSync(absPath, 'utf-8');
            if (regex.test(fileContent)) {
              errors.push(`Forbidden pattern found: ${pattern}`);
            }
          } catch {
            warnings.push(`Could not read file to check pattern: ${pattern}`);
          }
        }
      }
    }

    return {
      passed: errors.length === 0,
      errors,
      warnings,
    };
  }

  // -----------------------------------------------------------------------
  // File backup / restore (for THE RATCHET)
  // -----------------------------------------------------------------------

  private backupFile(relativePath: string): FileBackup {
    const absolutePath = resolve(config.projectRoot, relativePath);
    const existed = existsSync(absolutePath);
    let content: string | null = null;

    if (existed) {
      try {
        content = readFileSync(absolutePath, 'utf-8');
      } catch {
        content = null;
      }
    }

    return { path: relativePath, absolutePath, existed, content };
  }

  private restoreBackup(backup: FileBackup): void {
    try {
      if (backup.existed && backup.content !== null) {
        writeFileSync(backup.absolutePath, backup.content, 'utf-8');
      } else if (!backup.existed) {
        // File was newly created — remove it
        if (existsSync(backup.absolutePath)) {
          unlinkSync(backup.absolutePath);
        }
      }
    } catch (err) {
      console.error(
        `[AgentLoop] Failed to restore backup for ${backup.path}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // -----------------------------------------------------------------------
  // Post-completion validation
  // -----------------------------------------------------------------------

  /**
   * Run post-completion validation (separate from per-step ratchet).
   */
  private async runValidation(
    validationConfig: ValidationConfig,
    state: AgentState,
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Run the validation command
    if (validationConfig.command) {
      const cmdResult = await this.executor.execute('bash', {
        command: validationConfig.command,
        timeout: 120,
      });

      if (!cmdResult.success) {
        errors.push(
          `Post-completion validation command \`${validationConfig.command}\` failed:\n` +
          `${cmdResult.error ?? cmdResult.output}`,
        );
      }
    }

    // Custom validator
    if (validationConfig.custom) {
      try {
        const customResult = await validationConfig.custom(state);
        errors.push(...customResult.errors);
        warnings.push(...customResult.warnings);
      } catch (err) {
        errors.push(
          `Custom validator threw: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      passed: errors.length === 0,
      errors,
      warnings,
    };
  }

  // -----------------------------------------------------------------------
  // Context helpers
  // -----------------------------------------------------------------------

  /**
   * Build the system prompt including tool definitions and task context.
   */
  private buildSystemPrompt(task: AgentTask): string {
    const toolDocs = this.executor.formatForPrompt();

    const parts: string[] = [
      'You are MaxCode, an expert autonomous coding agent.',
      'You work iteratively: observe the environment, think about what to do, then act using tools.',
      '',
      `## Current Task`,
      task.goal,
      '',
    ];

    if (task.contextHints && task.contextHints.length > 0) {
      parts.push('## Context Hints');
      for (const hint of task.contextHints) {
        parts.push(`- ${hint}`);
      }
      parts.push('');
    }

    parts.push(toolDocs);
    parts.push('');
    parts.push('## Response Format');
    parts.push('When you want to use a tool, respond with a JSON object:');
    parts.push('```json');
    parts.push('{"tool": "tool_name", "args": {"param1": "value1"}}');
    parts.push('```');
    parts.push('');
    parts.push('When you have completed the task, respond with:');
    parts.push('```json');
    parts.push('{"done": true, "summary": "Description of what was accomplished"}');
    parts.push('```');
    parts.push('');
    parts.push('Always think step by step. Use read_file and grep to understand before editing.');
    parts.push('TypeScript changes must pass `tsc --noEmit` — if not, your edit will be reverted.');

    return parts.join('\n');
  }

  /**
   * Build the observation string for the current iteration.
   *
   * Includes the last tool result (or the initial prompt for iteration 0).
   */
  private buildObservation(state: AgentState): string {
    if (state.steps.length === 0) {
      return `Begin working on the task: ${state.task.goal}\n\nIteration 0/${state.task.maxIterations ?? DEFAULT_MAX_ITERATIONS}. Explore the codebase first.`;
    }

    const lastStep = state.steps[state.steps.length - 1];
    const parts: string[] = [];

    parts.push(`Iteration ${state.iteration}/${state.task.maxIterations ?? DEFAULT_MAX_ITERATIONS}.`);

    if (lastStep.result) {
      if (lastStep.result.success) {
        parts.push(`\nLast action: ${lastStep.action?.tool ?? 'unknown'} — SUCCESS`);
        parts.push(`Output:\n${lastStep.result.output.slice(0, 4000)}`);
      } else {
        parts.push(`\nLast action: ${lastStep.action?.tool ?? lastStep.result.toolName} — FAILED`);
        parts.push(`Error:\n${lastStep.result.error ?? lastStep.result.output}`);
        if (lastStep.result.error?.includes('RATCHET FAILED')) {
          parts.push('\nYour change was REVERTED because it failed type checking. Fix the issue and try again.');
        }
      }
    }

    return parts.join('\n');
  }

  /**
   * Build conversation history from previous steps for context.
   */
  private buildConversationHistory(state: AgentState): ChatMessage[] {
    const history: ChatMessage[] = [];

    for (const step of state.steps) {
      // The agent's thought/action as an assistant message
      if (step.action) {
        const actionJson = JSON.stringify({
          tool: step.action.tool,
          args: step.action.args,
        });
        history.push({
          role: 'assistant',
          content: step.thought
            ? `${step.thought}\n\n${actionJson}`
            : actionJson,
        });
      } else if (step.thought) {
        history.push({
          role: 'assistant',
          content: step.thought,
        });
      }

      // The tool result as a user message (environment feedback)
      if (step.result) {
        const resultStr = step.result.success
          ? `[${step.result.toolName}] SUCCESS:\n${step.result.output.slice(0, 2000)}`
          : `[${step.result.toolName}] ERROR:\n${step.result.error ?? step.result.output}`;
        history.push({
          role: 'user',
          content: resultStr,
        });
      }
    }

    return history;
  }

  /**
   * Build tool state (recent tool results) for context builder.
   */
  private buildToolState(state: AgentState): ContextToolResult[] {
    // Include the last N tool results for the context builder's tool state section
    const recentSteps = state.steps.slice(-10);
    const toolResults: ContextToolResult[] = [];

    for (const step of recentSteps) {
      if (step.result) {
        toolResults.push({
          name: step.result.toolName,
          output: step.result.success
            ? step.result.output.slice(0, 2000)
            : `ERROR: ${step.result.error ?? step.result.output}`,
          timestamp: new Date(step.timestamp).getTime(),
        });
      }
    }

    return toolResults;
  }

  // -----------------------------------------------------------------------
  // Memory integration
  // -----------------------------------------------------------------------

  private async ensureMemoryInit(): Promise<void> {
    if (this.memoryInitialized) return;
    try {
      await this.memoryManager.init();
      this.memoryInitialized = true;
    } catch (err) {
      console.warn(
        '[AgentLoop] Memory init failed, continuing without persistent memory:',
        err instanceof Error ? err.message : err,
      );
      this.memoryInitialized = true; // Don't retry
    }
  }

  /**
   * Store a step's outcome in working memory for future context retrieval.
   */
  private async storeStepInMemory(step: AgentStep): Promise<void> {
    try {
      const key = `step-${step.iteration}`;
      let value: string;

      if (step.action) {
        const outcome = step.result?.success ? 'SUCCESS' : 'FAILED';
        value = `[${step.action.tool}] ${outcome}: ${step.result?.output?.slice(0, 200) ?? step.result?.error?.slice(0, 200) ?? 'no output'}`;
      } else {
        value = `[thought] ${step.thought.slice(0, 200)}`;
      }

      // Store in working memory (importance based on success)
      const importance = step.result?.success ? 0.6 : 0.8; // Failures are more important to remember
      await this.memoryManager.remember(value, {
        key,
        importance,
        source: 'agent-loop',
        extractEntities: false, // Don't extract entities from step logs
      });
    } catch {
      // Memory storage is best-effort
    }
  }

  // -----------------------------------------------------------------------
  // Utilities
  // -----------------------------------------------------------------------

  /**
   * Generate a summary from the agent state when no explicit summary is provided.
   */
  private generateSummary(state: AgentState): string {
    const totalSteps = state.steps.length;
    const successSteps = state.steps.filter(s => s.result?.success).length;
    const failedSteps = state.steps.filter(s => s.result && !s.result.success).length;

    const toolsUsed = new Set(
      state.steps
        .filter(s => s.action)
        .map(s => s.action!.tool),
    );

    const lines: string[] = [
      `Task: ${state.task.goal}`,
      `Status: ${state.status}`,
      `Steps: ${totalSteps} total, ${successSteps} succeeded, ${failedSteps} failed`,
      `Tools used: ${Array.from(toolsUsed).join(', ') || 'none'}`,
    ];

    // Include the last successful step's output as context
    const lastSuccess = [...state.steps]
      .reverse()
      .find(s => s.result?.success);
    if (lastSuccess?.action) {
      lines.push(`Last successful action: ${lastSuccess.action.tool}`);
    }

    return lines.join('\n');
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let _loop: AgentLoop | null = null;

/**
 * Get or create a singleton AgentLoop instance.
 */
export function getAgentLoop(): AgentLoop {
  if (!_loop) _loop = new AgentLoop();
  return _loop;
}

/**
 * Create an AgentLoop with default wiring.
 *
 * Lazy: does NOT instantiate the router or memory at import time.
 * Only creates instances when called. Safe for test files to import
 * the module without needing API keys.
 */
export async function createAgentLoop(): Promise<AgentLoop> {
  // Dynamic imports to keep the module importable without side effects
  const { getRouter } = await import('./llm-router.js');
  const { getToolExecutor } = await import('./tool-executor.js');
  const { ContextBuilder: CB } = await import('./context-builder.js');
  const { MemoryManager: MM } = await import('../memory/index.js');

  const memoryManager = new MM();
  await memoryManager.init();

  return new AgentLoop({
    router: getRouter(),
    executor: getToolExecutor(),
    contextBuilder: new CB(),
    memoryManager,
  });
}
