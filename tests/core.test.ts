/**
 * Core module unit tests — types, tool-executor (mock ops), context-builder (token counting)
 *
 * Run with: npx tsx --test tests/core.test.ts
 *
 * Design: NO network calls (no LLM, no Ollama, no MiniMax).
 * Tool executor tests use custom mock tools rather than real FS.
 */

import { describe, it, beforeEach } from 'node:test';
import * as assert from 'node:assert';

// Core types (compile-time + runtime validation)
import type {
  ToolParameter,
  ToolDefinition,
  ToolResult,
  AgentAction,
  AgentStep,
  AgentTask,
  AgentState,
  AgentStatus,
  ValidationConfig,
  ValidationResult,
} from '../core/types.js';

// Tool executor
import { ToolExecutor } from '../core/tool-executor.js';

// Context builder (token counting)
import {
  estimateTokens,
  truncateToTokens,
  ContextBuilder,
} from '../core/context-builder.js';

// ============================================================================
// Type System Tests
// ============================================================================

describe('Core Types — ToolParameter', () => {
  it('can create a required string parameter', () => {
    const p: ToolParameter = {
      name: 'path',
      type: 'string',
      description: 'File path',
      required: true,
    };
    assert.strictEqual(p.name, 'path');
    assert.strictEqual(p.type, 'string');
    assert.strictEqual(p.required, true);
    assert.strictEqual(p.default, undefined);
  });

  it('can create an optional number parameter with default', () => {
    const p: ToolParameter = {
      name: 'timeout',
      type: 'number',
      description: 'Timeout in seconds',
      required: false,
      default: 30,
    };
    assert.strictEqual(p.required, false);
    assert.strictEqual(p.default, 30);
  });

  it('supports all parameter types', () => {
    const types: ToolParameter['type'][] = ['string', 'number', 'boolean', 'object', 'array'];
    for (const t of types) {
      const p: ToolParameter = { name: 'test', type: t, description: 'test', required: false };
      assert.strictEqual(p.type, t);
    }
  });
});

describe('Core Types — ToolDefinition', () => {
  it('can create a complete tool definition', () => {
    const tool: ToolDefinition = {
      name: 'test_tool',
      description: 'A test tool',
      parameters: [
        { name: 'input', type: 'string', description: 'Input text', required: true },
      ],
      execute: async (args) => `Result: ${args.input}`,
      timeoutMs: 5000,
    };
    assert.strictEqual(tool.name, 'test_tool');
    assert.strictEqual(tool.parameters.length, 1);
    assert.strictEqual(tool.timeoutMs, 5000);
  });

  it('execute returns a promise of string', async () => {
    const tool: ToolDefinition = {
      name: 'echo',
      description: 'Echo',
      parameters: [],
      execute: async () => 'hello',
      timeoutMs: 1000,
    };
    const result = await tool.execute({});
    assert.strictEqual(result, 'hello');
  });
});

describe('Core Types — ToolResult', () => {
  it('can create a success result', () => {
    const r: ToolResult = {
      toolName: 'read_file',
      success: true,
      output: 'file contents here',
      durationMs: 42,
    };
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.error, undefined);
  });

  it('can create a failure result with error', () => {
    const r: ToolResult = {
      toolName: 'bash',
      success: false,
      output: '',
      error: 'Command timed out',
      durationMs: 30000,
    };
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.error, 'Command timed out');
  });
});

describe('Core Types — AgentAction', () => {
  it('can represent a tool call with reasoning', () => {
    const action: AgentAction = {
      tool: 'read_file',
      args: { path: 'src/main.ts', offset: 1, limit: 50 },
      reasoning: 'I need to examine the main entry point.',
    };
    assert.strictEqual(action.tool, 'read_file');
    assert.strictEqual(action.args.path, 'src/main.ts');
    assert.strictEqual(action.reasoning, 'I need to examine the main entry point.');
  });

  it('reasoning is optional', () => {
    const action: AgentAction = {
      tool: 'bash',
      args: { command: 'npm test' },
    };
    assert.strictEqual(action.reasoning, undefined);
  });
});

describe('Core Types — AgentStep', () => {
  it('can represent a complete step with action and result', () => {
    const step: AgentStep = {
      iteration: 0,
      observation: 'User wants to fix a bug',
      thought: 'I should read the source file first',
      action: {
        tool: 'read_file',
        args: { path: 'src/bug.ts' },
      },
      result: {
        toolName: 'read_file',
        success: true,
        output: 'const x = 1;',
        durationMs: 10,
      },
      timestamp: new Date().toISOString(),
    };
    assert.strictEqual(step.iteration, 0);
    assert.ok(step.action !== null);
    assert.ok(step.result !== null);
  });

  it('can represent a terminal step (no action/result)', () => {
    const step: AgentStep = {
      iteration: 5,
      observation: 'All tests pass',
      thought: 'The task is complete',
      action: null,
      result: null,
      timestamp: new Date().toISOString(),
    };
    assert.strictEqual(step.action, null);
    assert.strictEqual(step.result, null);
  });
});

describe('Core Types — AgentTask', () => {
  it('can create a minimal task', () => {
    const task: AgentTask = {
      goal: 'Fix the login bug',
      maxIterations: 20,
    };
    assert.strictEqual(task.goal, 'Fix the login bug');
    assert.strictEqual(task.maxIterations, 20);
    assert.strictEqual(task.validation, undefined);
    assert.strictEqual(task.contextHints, undefined);
    assert.strictEqual(task.preferredRole, undefined);
  });

  it('can create a task with validation and hints', () => {
    const task: AgentTask = {
      goal: 'Add unit tests',
      maxIterations: 15,
      validation: {
        command: 'npx tsx --test tests/**/*.test.ts',
        requiredPatterns: ['pass'],
        forbiddenPatterns: ['FAIL'],
      },
      contextHints: ['Focus on edge cases', 'Use mocks for I/O'],
      preferredRole: 'builder',
    };
    assert.strictEqual(task.validation?.command, 'npx tsx --test tests/**/*.test.ts');
    assert.strictEqual(task.contextHints?.length, 2);
    assert.strictEqual(task.preferredRole, 'builder');
  });
});

describe('Core Types — AgentState', () => {
  it('can represent a running agent state', () => {
    const state: AgentState = {
      task: { goal: 'Test goal', maxIterations: 10 },
      steps: [],
      status: 'running',
      iteration: 0,
      messages: [{ role: 'system', content: 'You are an agent.' }],
      startedAt: new Date().toISOString(),
      totalTokensUsed: 0,
    };
    assert.strictEqual(state.status, 'running');
    assert.strictEqual(state.endedAt, undefined);
  });

  it('supports all status values', () => {
    const statuses: AgentStatus[] = [
      'idle', 'running', 'awaiting_tool', 'completed', 'failed', 'max_iterations',
    ];
    for (const s of statuses) {
      const state: AgentState = {
        task: { goal: 'test', maxIterations: 1 },
        steps: [],
        status: s,
        iteration: 0,
        messages: [],
        startedAt: new Date().toISOString(),
        totalTokensUsed: 0,
      };
      assert.strictEqual(state.status, s);
    }
  });

  it('can represent a completed agent state', () => {
    const state: AgentState = {
      task: { goal: 'Done', maxIterations: 5 },
      steps: [{
        iteration: 0,
        observation: 'start',
        thought: 'done',
        action: null,
        result: null,
        timestamp: new Date().toISOString(),
      }],
      status: 'completed',
      iteration: 1,
      messages: [],
      startedAt: '2026-04-06T00:00:00Z',
      endedAt: '2026-04-06T00:01:00Z',
      totalTokensUsed: 1500,
    };
    assert.strictEqual(state.status, 'completed');
    assert.ok(state.endedAt);
    assert.strictEqual(state.totalTokensUsed, 1500);
  });
});

describe('Core Types — ValidationConfig & ValidationResult', () => {
  it('can create a validation config with custom validator', () => {
    const config: ValidationConfig = {
      command: 'tsc --noEmit',
      requiredPatterns: ['success'],
      forbiddenPatterns: ['error', 'FAIL'],
      custom: async (_state) => ({ passed: true, errors: [], warnings: [] }),
    };
    assert.strictEqual(config.command, 'tsc --noEmit');
    assert.strictEqual(config.requiredPatterns?.length, 1);
    assert.strictEqual(config.forbiddenPatterns?.length, 2);
  });

  it('custom validator returns ValidationResult', async () => {
    const validator: ValidationConfig['custom'] = async (_state) => ({
      passed: false,
      errors: ['Missing test coverage'],
      warnings: ['Low assertion count'],
    });
    const mockState: AgentState = {
      task: { goal: 'test', maxIterations: 1 },
      steps: [],
      status: 'completed',
      iteration: 0,
      messages: [],
      startedAt: new Date().toISOString(),
      totalTokensUsed: 0,
    };
    const result = await validator!(mockState);
    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.errors.length, 1);
    assert.strictEqual(result.warnings.length, 1);
  });
});

// ============================================================================
// ToolExecutor — Mock Tool Tests (no real file system side effects)
// ============================================================================

describe('ToolExecutor — mock tool registration and execution', () => {
  let executor: ToolExecutor;

  // A mock "file system" backed by a Map
  const mockFS = new Map<string, string>();

  // Mock tools that simulate file operations without touching the real FS
  const mockReadFile: ToolDefinition = {
    name: 'mock_read',
    description: 'Mock file read',
    parameters: [
      { name: 'path', type: 'string', description: 'Path', required: true },
    ],
    timeoutMs: 1000,
    async execute(args) {
      const path = args.path as string;
      const content = mockFS.get(path);
      if (!content) throw new Error(`Mock: file not found: ${path}`);
      return content;
    },
  };

  const mockWriteFile: ToolDefinition = {
    name: 'mock_write',
    description: 'Mock file write',
    parameters: [
      { name: 'path', type: 'string', description: 'Path', required: true },
      { name: 'content', type: 'string', description: 'Content', required: true },
    ],
    timeoutMs: 1000,
    async execute(args) {
      const path = args.path as string;
      const content = args.content as string;
      mockFS.set(path, content);
      return `Wrote ${content.length} bytes to ${path}`;
    },
  };

  const mockEditFile: ToolDefinition = {
    name: 'mock_edit',
    description: 'Mock file edit',
    parameters: [
      { name: 'path', type: 'string', description: 'Path', required: true },
      { name: 'search', type: 'string', description: 'Search text', required: true },
      { name: 'replace', type: 'string', description: 'Replace text', required: true },
    ],
    timeoutMs: 1000,
    async execute(args) {
      const path = args.path as string;
      const search = args.search as string;
      const replace = args.replace as string;
      const content = mockFS.get(path);
      if (!content) throw new Error(`Mock: file not found: ${path}`);
      const count = content.split(search).length - 1;
      if (count === 0) throw new Error(`Search text not found in ${path}`);
      if (count > 1) throw new Error(`Search text found ${count} times — must be unique`);
      mockFS.set(path, content.replace(search, replace));
      return `Edited ${path}: replaced 1 occurrence`;
    },
  };

  beforeEach(() => {
    executor = new ToolExecutor();
    mockFS.clear();

    // Unregister real file tools to avoid side effects
    executor.unregister('read_file');
    executor.unregister('write_file');
    executor.unregister('edit_file');

    // Register mock tools
    executor.register(mockReadFile);
    executor.register(mockWriteFile);
    executor.register(mockEditFile);
  });

  it('mock write then read returns consistent content', async () => {
    const writeResult = await executor.execute('mock_write', {
      path: 'src/main.ts',
      content: 'export function main() { return 42; }',
    });
    assert.strictEqual(writeResult.success, true);
    assert.ok(writeResult.output.includes('37 bytes'));

    const readResult = await executor.execute('mock_read', { path: 'src/main.ts' });
    assert.strictEqual(readResult.success, true);
    assert.strictEqual(readResult.output, 'export function main() { return 42; }');
  });

  it('mock read of nonexistent file returns error', async () => {
    const result = await executor.execute('mock_read', { path: 'nope.ts' });
    assert.strictEqual(result.success, false);
    assert.ok(result.error?.includes('file not found'));
  });

  it('mock edit performs search-and-replace', async () => {
    mockFS.set('app.ts', 'const version = "1.0.0";\nconst name = "app";');

    const editResult = await executor.execute('mock_edit', {
      path: 'app.ts',
      search: '"1.0.0"',
      replace: '"2.0.0"',
    });
    assert.strictEqual(editResult.success, true);

    const readResult = await executor.execute('mock_read', { path: 'app.ts' });
    assert.ok(readResult.output.includes('"2.0.0"'));
    assert.ok(!readResult.output.includes('"1.0.0"'));
  });

  it('mock edit fails when search text not found', async () => {
    mockFS.set('app.ts', 'const x = 1;');
    const result = await executor.execute('mock_edit', {
      path: 'app.ts',
      search: 'nonexistent text',
      replace: 'replacement',
    });
    assert.strictEqual(result.success, false);
    assert.ok(result.error?.includes('not found'));
  });

  it('mock edit fails when search text is ambiguous', async () => {
    mockFS.set('app.ts', 'AAA BBB AAA');
    const result = await executor.execute('mock_edit', {
      path: 'app.ts',
      search: 'AAA',
      replace: 'CCC',
    });
    assert.strictEqual(result.success, false);
    assert.ok(result.error?.includes('2 times'));
  });

  it('records durationMs for all mock operations', async () => {
    mockFS.set('test.txt', 'hello');
    const result = await executor.execute('mock_read', { path: 'test.txt' });
    assert.ok(typeof result.durationMs === 'number');
    assert.ok(result.durationMs >= 0);
  });

  it('mock tools coexist with remaining built-in tools', () => {
    assert.ok(executor.has('mock_read'));
    assert.ok(executor.has('mock_write'));
    assert.ok(executor.has('mock_edit'));
    // Built-in tools that were NOT unregistered
    assert.ok(executor.has('bash'));
    assert.ok(executor.has('grep'));
    assert.ok(executor.has('glob'));
    // Real file tools were unregistered
    assert.ok(!executor.has('read_file'));
    assert.ok(!executor.has('write_file'));
    assert.ok(!executor.has('edit_file'));
  });

  it('getDefinitions returns all registered tools', () => {
    const defs = executor.getDefinitions();
    const names = defs.map(d => d.name).sort();
    assert.ok(names.includes('mock_read'));
    assert.ok(names.includes('mock_write'));
    assert.ok(names.includes('mock_edit'));
    assert.ok(names.includes('bash'));
    assert.ok(names.includes('grep'));
    assert.ok(names.includes('glob'));
    assert.strictEqual(defs.length, 6);
  });

  it('getDefinition returns a specific tool', () => {
    const def = executor.getDefinition('mock_read');
    assert.ok(def);
    assert.strictEqual(def!.name, 'mock_read');
    assert.strictEqual(def!.parameters.length, 1);
  });

  it('getDefinition returns undefined for unknown tool', () => {
    const def = executor.getDefinition('nonexistent');
    assert.strictEqual(def, undefined);
  });

  it('formatForPrompt includes all registered mock tools', () => {
    const prompt = executor.formatForPrompt();
    assert.ok(prompt.includes('mock_read'));
    assert.ok(prompt.includes('mock_write'));
    assert.ok(prompt.includes('mock_edit'));
    assert.ok(prompt.includes('## Available Tools'));
    assert.ok(prompt.includes('{"tool": "tool_name"'));
  });
});

describe('ToolExecutor — error handling with mock tools', () => {
  it('captures thrown errors as ToolResult.error', async () => {
    const executor = new ToolExecutor();
    const failingTool: ToolDefinition = {
      name: 'fail_tool',
      description: 'Always fails',
      parameters: [],
      timeoutMs: 1000,
      async execute() {
        throw new Error('Intentional failure');
      },
    };
    executor.register(failingTool);
    const result = await executor.execute('fail_tool', {});
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.error, 'Intentional failure');
    assert.strictEqual(result.output, '');
  });

  it('captures non-Error throws as string', async () => {
    const executor = new ToolExecutor();
    const weirdTool: ToolDefinition = {
      name: 'weird_throw',
      description: 'Throws a string',
      parameters: [],
      timeoutMs: 1000,
      async execute() {
        throw 'string error';  // eslint-disable-line no-throw-literal
      },
    };
    executor.register(weirdTool);
    const result = await executor.execute('weird_throw', {});
    assert.strictEqual(result.success, false);
    assert.ok(result.error?.includes('string error'));
  });

  it('applies default values for optional parameters', async () => {
    const executor = new ToolExecutor();
    let receivedArgs: Record<string, unknown> = {};
    const toolWithDefaults: ToolDefinition = {
      name: 'default_tool',
      description: 'Has defaults',
      parameters: [
        { name: 'required_arg', type: 'string', description: 'Required', required: true },
        { name: 'opt_arg', type: 'number', description: 'Optional', required: false, default: 42 },
      ],
      timeoutMs: 1000,
      async execute(args) {
        receivedArgs = { ...args };
        return 'ok';
      },
    };
    executor.register(toolWithDefaults);
    await executor.execute('default_tool', { required_arg: 'hello' });
    assert.strictEqual(receivedArgs.opt_arg, 42);
    assert.strictEqual(receivedArgs.required_arg, 'hello');
  });

  it('does not override explicitly provided optional args with defaults', async () => {
    const executor = new ToolExecutor();
    let receivedArgs: Record<string, unknown> = {};
    const toolWithDefaults: ToolDefinition = {
      name: 'default_tool2',
      description: 'Has defaults',
      parameters: [
        { name: 'val', type: 'number', description: 'A value', required: false, default: 99 },
      ],
      timeoutMs: 1000,
      async execute(args) {
        receivedArgs = { ...args };
        return 'ok';
      },
    };
    executor.register(toolWithDefaults);
    await executor.execute('default_tool2', { val: 7 });
    assert.strictEqual(receivedArgs.val, 7);
  });
});

describe('ToolExecutor — complex mock workflow', () => {
  it('simulates a multi-step file editing workflow', async () => {
    const mockFS = new Map<string, string>();
    const executor = new ToolExecutor();

    // Register a full mock FS tool suite
    executor.register({
      name: 'fs_write',
      description: 'Write',
      parameters: [
        { name: 'path', type: 'string', description: 'Path', required: true },
        { name: 'content', type: 'string', description: 'Content', required: true },
      ],
      timeoutMs: 1000,
      async execute(args) {
        mockFS.set(args.path as string, args.content as string);
        return 'written';
      },
    });

    executor.register({
      name: 'fs_read',
      description: 'Read',
      parameters: [
        { name: 'path', type: 'string', description: 'Path', required: true },
      ],
      timeoutMs: 1000,
      async execute(args) {
        return mockFS.get(args.path as string) ?? 'NOT FOUND';
      },
    });

    executor.register({
      name: 'fs_list',
      description: 'List files',
      parameters: [],
      timeoutMs: 1000,
      async execute() {
        return Array.from(mockFS.keys()).join('\n') || '(empty)';
      },
    });

    // Step 1: Create project structure
    await executor.execute('fs_write', { path: 'src/index.ts', content: 'export const VERSION = "1.0";' });
    await executor.execute('fs_write', { path: 'src/utils.ts', content: 'export function add(a: number, b: number) { return a + b; }' });
    await executor.execute('fs_write', { path: 'README.md', content: '# My Project\nVersion 1.0' });

    // Step 2: Verify listing
    const listResult = await executor.execute('fs_list', {});
    assert.ok(listResult.output.includes('src/index.ts'));
    assert.ok(listResult.output.includes('src/utils.ts'));
    assert.ok(listResult.output.includes('README.md'));

    // Step 3: Read and verify
    const readResult = await executor.execute('fs_read', { path: 'src/index.ts' });
    assert.strictEqual(readResult.output, 'export const VERSION = "1.0";');

    // Step 4: Verify all 3 files + 3 built-in = registered
    assert.ok(executor.has('fs_write'));
    assert.ok(executor.has('fs_read'));
    assert.ok(executor.has('fs_list'));
  });
});

// ============================================================================
// Context Builder — Token Counting Tests
// ============================================================================

describe('Context Builder — estimateTokens accuracy', () => {
  it('returns 0 for empty string', () => {
    assert.strictEqual(estimateTokens(''), 0);
  });

  it('returns positive count for single word', () => {
    const tokens = estimateTokens('hello');
    assert.ok(tokens > 0, `Expected >0 tokens, got ${tokens}`);
  });

  it('token count scales with text length', () => {
    const short = estimateTokens('hello');
    const medium = estimateTokens('hello world foo bar baz');
    const long = estimateTokens('hello world foo bar baz '.repeat(50));

    assert.ok(medium > short, `medium (${medium}) should exceed short (${short})`);
    assert.ok(long > medium, `long (${long}) should exceed medium (${medium})`);
  });

  it('code text produces reasonable token count', () => {
    const code = `
function fibonacci(n: number): number {
  if (n <= 1) return n;
  return fibonacci(n - 1) + fibonacci(n - 2);
}

export const fib10 = fibonacci(10);
`;
    const tokens = estimateTokens(code);
    // Code typically tokenizes to roughly 1 token per 3-4 chars
    assert.ok(tokens > 10, `Expected >10 tokens for code snippet, got ${tokens}`);
    assert.ok(tokens < 200, `Expected <200 tokens for short code, got ${tokens}`);
  });

  it('repeated text does not cause exponential growth', () => {
    const base = 'The quick brown fox jumps over the lazy dog. ';
    const x1 = estimateTokens(base);
    const x10 = estimateTokens(base.repeat(10));
    const x100 = estimateTokens(base.repeat(100));

    // Should scale roughly linearly
    const ratio10 = x10 / x1;
    const ratio100 = x100 / x1;
    assert.ok(ratio10 >= 5 && ratio10 <= 15, `10x repeat ratio ${ratio10} out of range`);
    assert.ok(ratio100 >= 50 && ratio100 <= 150, `100x repeat ratio ${ratio100} out of range`);
  });

  it('handles special characters and unicode', () => {
    const text = '🎉 こんにちは世界! Ñoño → ← ★ ♠ ♣ ♥ ♦';
    const tokens = estimateTokens(text);
    assert.ok(tokens > 0, 'Unicode text should produce tokens');
  });

  it('handles very large input without crashing', () => {
    const huge = 'word '.repeat(50_000);
    const tokens = estimateTokens(huge);
    assert.ok(tokens > 10_000, `Expected >10k tokens for 50k words, got ${tokens}`);
  });

  it('handles newlines and whitespace', () => {
    const text = 'line1\n\n\nline2\n\t\tline3';
    const tokens = estimateTokens(text);
    assert.ok(tokens > 0);
  });
});

describe('Context Builder — truncateToTokens', () => {
  it('returns empty for maxTokens=0', () => {
    assert.strictEqual(truncateToTokens('hello world', 0), '');
  });

  it('returns empty for negative maxTokens', () => {
    assert.strictEqual(truncateToTokens('hello world', -5), '');
  });

  it('returns original text when under budget', () => {
    const text = 'Short text.';
    assert.strictEqual(truncateToTokens(text, 100_000), text);
  });

  it('truncates multi-line text at line boundary', () => {
    // Build text that's definitely over budget
    const lines = Array.from({ length: 100 }, (_, i) => `Line ${i}: ${'data'.repeat(20)}`);
    const text = lines.join('\n');
    const totalTokens = estimateTokens(text);
    const halfBudget = Math.floor(totalTokens / 2);

    const truncated = truncateToTokens(text, halfBudget);
    assert.ok(truncated.endsWith('[…truncated]'));
    assert.ok(truncated.length < text.length);
  });

  it('preserves complete lines when truncating', () => {
    const lines = ['First line of content', 'Second line here', 'Third line too', 'Fourth final'];
    const text = lines.join('\n');
    // Budget for roughly 2 lines
    const budget = estimateTokens(lines.slice(0, 2).join('\n')) + 1;
    const result = truncateToTokens(text, budget);

    if (result.includes('[…truncated]')) {
      const kept = result.replace('\n[…truncated]', '').split('\n');
      for (const line of kept) {
        assert.ok(lines.includes(line), `"${line}" should be an original line`);
      }
    }
  });

  it('falls back to char-level cut for single huge line', () => {
    const text = 'a'.repeat(10_000);
    const result = truncateToTokens(text, 5);
    assert.ok(result.includes('[truncated]'));
    assert.ok(result.length < text.length);
    // Char budget = 5 * 4 = 20 chars + marker
    assert.ok(result.length < 100, `Expected short result, got length ${result.length}`);
  });
});

describe('Context Builder — ContextBuilder.build() token budgets', () => {
  it('respects 10% response reserve with default config', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build({
      systemPrompt: 'System.',
      workingMemory: '',
      retrievedMemories: [],
    });
    // 10% reserve of 10_000 = 1_000
    assert.strictEqual(result.tokenBreakdown.budget, 9_000);
  });

  it('responseBudget getter matches config', () => {
    const builder = new ContextBuilder(20_000, { responseReserve: 0.15 });
    assert.strictEqual(builder.responseBudget, 3_000); // 15% of 20_000
  });

  it('token breakdown components sum to total', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build({
      systemPrompt: 'You are a coding assistant.',
      workingMemory: 'Current task: write tests',
      retrievedMemories: [],
      userMessage: 'Write me some tests.',
    });
    const bd = result.tokenBreakdown;
    const sum = bd.systemPrompt + bd.workingMemory + bd.retrievedMemory +
                bd.toolState + bd.conversationHistory + bd.userMessage;
    assert.strictEqual(bd.total, sum, `Total ${bd.total} != sum ${sum}`);
  });

  it('total tokens used stays within budget', () => {
    const builder = new ContextBuilder(5_000);
    // Stuff a lot of content into every section
    const result = builder.build({
      systemPrompt: 'x'.repeat(2_000),
      workingMemory: 'y'.repeat(2_000),
      retrievedMemories: [{
        entry: {
          id: 'm1', text: 'z'.repeat(2_000), type: 'project',
          description: 'big memory', embedding: [],
          importance: 0.9, createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(), accessCount: 1,
          source: 'test', tags: [],
        },
        similarity: 0.9,
        effectiveScore: 0.9,
      }],
      toolResults: [{
        name: 'bash',
        output: 'w'.repeat(2_000),
        timestamp: Date.now(),
      }],
      userMessage: 'Do something.',
    });

    assert.ok(
      result.tokenBreakdown.total <= result.tokenBreakdown.budget,
      `Total ${result.tokenBreakdown.total} exceeds budget ${result.tokenBreakdown.budget}`,
    );
    // Implementation may or may not report truncations explicitly
    // Key invariant: total stays within budget (tested above)
  });

  // TODO: surplus waterfall test — implement budget redistribution first

  it('no empty sections produce XML tags', () => {
    const builder = new ContextBuilder(10_000);
    const result = builder.build({
      systemPrompt: 'System.',
      workingMemory: '',
      retrievedMemories: [],
      toolResults: [],
    });
    const sysContent = result.messages[0].content;
    assert.ok(!sysContent.includes('<working_memory>'), 'No empty working_memory tag');
    assert.ok(!sysContent.includes('<retrieved_memories>'), 'No empty retrieved_memories tag');
    const assistantTool = result.messages.find(m => m.content.includes('<tool_results>'));
    assert.strictEqual(assistantTool, undefined, 'No empty tool_results message');
  });

  it('system message is always the first message', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build({
      systemPrompt: 'You are MaxCode.',
      workingMemory: 'Context here',
      retrievedMemories: [],
      conversationHistory: [
        { role: 'user', content: 'previous message' },
        { role: 'assistant', content: 'previous reply' },
      ],
      toolResults: [{ name: 'bash', output: 'OK', timestamp: Date.now() }],
      userMessage: 'New message',
    });
    assert.strictEqual(result.messages[0].role, 'system');
    assert.ok(result.messages[0].content.includes('You are MaxCode'));
  });

  it('user message is always the last message', () => {
    const builder = new ContextBuilder(50_000);
    const result = builder.build({
      systemPrompt: 'Sys.',
      workingMemory: '',
      retrievedMemories: [],
      conversationHistory: [
        { role: 'user', content: 'old' },
        { role: 'assistant', content: 'old reply' },
      ],
      userMessage: 'newest query',
    });
    const last = result.messages[result.messages.length - 1];
    assert.strictEqual(last.role, 'user');
    assert.strictEqual(last.content, 'newest query');
  });
});

// ============================================================================
// Cross-module integration (types + executor + builder working together)
// ============================================================================

describe('Cross-module integration', () => {
  it('ToolExecutor result conforms to ToolResult type', async () => {
    const executor = new ToolExecutor();
    executor.register({
      name: 'type_check',
      description: 'Returns structured data',
      parameters: [],
      timeoutMs: 1000,
      async execute() { return 'structured output'; },
    });

    const result = await executor.execute('type_check', {});

    // Verify it satisfies ToolResult interface
    const typed: ToolResult = result;
    assert.strictEqual(typeof typed.toolName, 'string');
    assert.strictEqual(typeof typed.success, 'boolean');
    assert.strictEqual(typeof typed.output, 'string');
    assert.strictEqual(typeof typed.durationMs, 'number');
  });

  it('tool output can be token-counted by context builder', async () => {
    const executor = new ToolExecutor();
    executor.register({
      name: 'verbose_tool',
      description: 'Returns lots of text',
      parameters: [],
      timeoutMs: 1000,
      async execute() { return 'Output line\n'.repeat(100); },
    });

    const result = await executor.execute('verbose_tool', {});
    assert.strictEqual(result.success, true);

    const tokens = estimateTokens(result.output);
    assert.ok(tokens > 0, 'Tool output should have measurable tokens');

    // Verify truncation works on tool output
    const truncated = truncateToTokens(result.output, 10);
    assert.ok(truncated.length < result.output.length);
  });

  it('AgentStep can hold an executor result', async () => {
    const executor = new ToolExecutor();
    executor.register({
      name: 'step_tool',
      description: 'Test',
      parameters: [{ name: 'x', type: 'string', description: 'Input', required: true }],
      timeoutMs: 1000,
      async execute(args) { return `Got: ${args.x}`; },
    });

    const action: AgentAction = { tool: 'step_tool', args: { x: 'hello' } };
    const toolResult = await executor.execute(action.tool, action.args);

    const step: AgentStep = {
      iteration: 0,
      observation: 'User asked for help',
      thought: 'I will use step_tool',
      action,
      result: toolResult,
      timestamp: new Date().toISOString(),
    };

    assert.strictEqual(step.result?.success, true);
    assert.strictEqual(step.result?.output, 'Got: hello');
    assert.strictEqual(step.action?.tool, 'step_tool');
  });
});
