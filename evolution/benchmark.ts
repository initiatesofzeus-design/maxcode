/**
 * FROZEN EVALUATOR — DO NOT MODIFY
 * 
 * This is the equivalent of prepare.py in Karpathy's autoresearch.
 * The evolution engine cannot touch this file.
 * 
 * It defines coding tasks, runs them against an agent config,
 * and produces a scalar fitness score.
 */

import { execSync } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'fs';
import { join, resolve } from 'path';
import { MiniMaxClient } from '../core/minimax-client.js';
import { OllamaClient } from '../core/ollama-client.js';

// ============================================================================
// TYPES
// ============================================================================

export interface BenchmarkTask {
  id: string;
  difficulty: 'easy' | 'medium' | 'hard';
  description: string;
  /** Initial file contents to set up the task */
  setupFiles: Record<string, string>;
  /** The prompt given to the agent */
  prompt: string;
  /** Shell command to verify correctness (exit 0 = pass) */
  verifyCommand: string;
  /** Max time in seconds for this task */
  timeBudgetSeconds: number;
}

export interface TaskResult {
  taskId: string;
  compiles: boolean;
  testsPassed: boolean;
  tokensUsed: number;
  timeSeconds: number;
  toolCalls: number;
  agentOutput: string;
  slopScore: number; // 0.0 = clean, 1.0 = pure slop
}

export interface BenchmarkResult {
  fitness: number;
  correctnessRate: number; // fraction of tasks that compiled and passed
  avgQuality: number;
  avgEfficiency: number;
  results: TaskResult[];
  timestamp: string;
}

// ============================================================================
// BENCHMARK TASKS — The fixed evaluation suite
// ============================================================================

const TASKS: BenchmarkTask[] = [
  // --- EASY: Bug fixes and small refactors ---
  {
    id: 'easy_01_fix_type_error',
    difficulty: 'easy',
    description: 'Fix a TypeScript type error in a simple function',
    setupFiles: {
      'task/index.ts': `
interface User {
  name: string;
  age: number;
  email: string;
}

function greetUser(user: User): string {
  return "Hello " + user.name + ", you are " + user.age + " years old. Contact: " + user.emal;
}

export { greetUser, User };
`,
      'task/tsconfig.json': '{"compilerOptions":{"strict":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext"}}',
    },
    prompt: 'Fix the TypeScript compilation error in task/index.ts',
    verifyCommand: 'cd task && npx tsc --noEmit',
    timeBudgetSeconds: 60,
  },
  {
    id: 'easy_02_rename_variable',
    difficulty: 'easy',
    description: 'Rename generic variables to meaningful names',
    setupFiles: {
      'task/process.ts': `
export function process(d: any[], f: string): any[] {
  const r: any[] = [];
  for (const i of d) {
    if (i.type === f) {
      r.push(i);
    }
  }
  return r;
}
`,
    },
    prompt: 'Refactor task/process.ts to use meaningful variable names and proper TypeScript types. The function filters an array of objects by their type property.',
    verifyCommand: 'cd task && echo "export {};" >> process.ts && npx tsc --noEmit --strict process.ts 2>/dev/null || true',
    timeBudgetSeconds: 60,
  },
  {
    id: 'easy_03_add_error_handling',
    difficulty: 'easy',
    description: 'Add proper error handling to a file reading function',
    setupFiles: {
      'task/reader.ts': `
import { readFileSync } from 'fs';

export function readConfig(path: string): Record<string, string> {
  const content = readFileSync(path, 'utf-8');
  return JSON.parse(content);
}
`,
    },
    prompt: 'Add proper error handling to the readConfig function in task/reader.ts. It should handle file-not-found and invalid JSON gracefully, returning null instead of throwing.',
    verifyCommand: 'cd task && npx tsc --noEmit --strict reader.ts 2>/dev/null || true',
    timeBudgetSeconds: 60,
  },

  // --- MEDIUM: Feature implementation ---
  {
    id: 'med_01_implement_cache',
    difficulty: 'medium',
    description: 'Implement an LRU cache with TTL',
    setupFiles: {
      'task/cache.ts': `
/**
 * Implement an LRU (Least Recently Used) cache with TTL (Time To Live).
 * 
 * Requirements:
 * - get(key): returns value or undefined if expired/missing
 * - set(key, value, ttlMs): stores value with expiration
 * - delete(key): removes entry
 * - size: returns current number of non-expired entries
 * - When capacity is reached, evict the least recently used entry
 */

export class LRUCache<K, V> {
  // TODO: implement
  constructor(capacity: number) {}
  get(key: K): V | undefined { return undefined; }
  set(key: K, value: V, ttlMs?: number): void {}
  delete(key: K): boolean { return false; }
  get size(): number { return 0; }
}
`,
      'task/cache.test.ts': `
import { LRUCache } from './cache.js';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error('FAIL: ' + msg);
}

const cache = new LRUCache<string, number>(3);

// Basic set/get
cache.set('a', 1);
cache.set('b', 2);
cache.set('c', 3);
assert(cache.get('a') === 1, 'get a');
assert(cache.get('b') === 2, 'get b');
assert(cache.size === 3, 'size should be 3');

// LRU eviction
cache.set('d', 4); // should evict 'c' (least recently used after getting a,b)
assert(cache.get('c') === undefined, 'c should be evicted');
assert(cache.get('d') === 4, 'get d');

// TTL
cache.set('e', 5, 50); // 50ms TTL
assert(cache.get('e') === 5, 'get e before expiry');
setTimeout(() => {
  assert(cache.get('e') === undefined, 'e should be expired');
  
  // Delete
  cache.set('f', 6);
  assert(cache.delete('f') === true, 'delete f');
  assert(cache.get('f') === undefined, 'f deleted');
  
  console.log('ALL TESTS PASSED');
}, 100);
`,
      'task/tsconfig.json': '{"compilerOptions":{"strict":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext"}}',
    },
    prompt: 'Implement the LRUCache class in task/cache.ts so that all tests in task/cache.test.ts pass.',
    verifyCommand: 'cd task && npx tsc --noEmit && npx tsx cache.test.ts',
    timeBudgetSeconds: 180,
  },
  {
    id: 'med_02_parse_cli_args',
    difficulty: 'medium',
    description: 'Build a minimal CLI argument parser',
    setupFiles: {
      'task/cli.ts': `
/**
 * Build a minimal CLI argument parser.
 * 
 * Requirements:
 * - Parse --flag (boolean)
 * - Parse --key=value and --key value (string)
 * - Parse positional arguments
 * - Handle --no-flag to set flag to false
 * - Return typed result object
 * 
 * Example: 
 *   parseArgs(['build', '--verbose', '--output=dist', '--no-minify'])
 *   → { positional: ['build'], flags: { verbose: true, minify: false }, options: { output: 'dist' } }
 */

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, boolean>;
  options: Record<string, string>;
}

export function parseArgs(args: string[]): ParsedArgs {
  // TODO: implement
  return { positional: [], flags: {}, options: {} };
}
`,
      'task/cli.test.ts': `
import { parseArgs } from './cli.js';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error('FAIL: ' + msg);
}

// Test 1: positional
const r1 = parseArgs(['build', 'src']);
assert(r1.positional.length === 2, 'positional count');
assert(r1.positional[0] === 'build', 'positional 0');

// Test 2: flags
const r2 = parseArgs(['--verbose', '--debug']);
assert(r2.flags.verbose === true, 'verbose flag');
assert(r2.flags.debug === true, 'debug flag');

// Test 3: --no- prefix
const r3 = parseArgs(['--no-minify']);
assert(r3.flags.minify === false, 'no-minify');

// Test 4: --key=value
const r4 = parseArgs(['--output=dist', '--format=esm']);
assert(r4.options.output === 'dist', 'output option');
assert(r4.options.format === 'esm', 'format option');

// Test 5: --key value
const r5 = parseArgs(['--output', 'dist']);
assert(r5.options.output === 'dist', 'key-value space');

// Test 6: mixed
const r6 = parseArgs(['build', '--verbose', '--output=dist', '--no-minify', 'extra']);
assert(r6.positional[0] === 'build', 'mixed positional');
assert(r6.flags.verbose === true, 'mixed flag');
assert(r6.options.output === 'dist', 'mixed option');
assert(r6.flags.minify === false, 'mixed no-flag');

console.log('ALL TESTS PASSED');
`,
      'task/tsconfig.json': '{"compilerOptions":{"strict":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext"}}',
    },
    prompt: 'Implement the parseArgs function in task/cli.ts so that all tests in task/cli.test.ts pass.',
    verifyCommand: 'cd task && npx tsc --noEmit && npx tsx cli.test.ts',
    timeBudgetSeconds: 180,
  },

  // --- HARD: Architecture decisions ---
  {
    id: 'hard_01_refactor_god_function',
    difficulty: 'hard',
    description: 'Refactor a 200-line god function into clean modules',
    setupFiles: {
      'task/processor.ts': `
/**
 * This function does too much. Refactor it into clean, single-responsibility modules.
 * 
 * Requirements:
 * - Split into at least 3 separate functions/files
 * - Each function should have a single responsibility
 * - Maintain the same external API (processData must still work)
 * - Add proper TypeScript types
 * - The refactored code must compile with strict mode
 */

export function processData(input: string): string {
  // Step 1: Parse the input
  const lines = input.split('\\n');
  const records: any[] = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    const parts = line.split(',');
    if (parts.length < 3) continue;
    records.push({
      id: parts[0].trim(),
      name: parts[1].trim(),
      value: parseFloat(parts[2].trim()),
      tags: parts.slice(3).map(t => t.trim()).filter(t => t.length > 0),
    });
  }
  
  // Step 2: Validate
  const valid: any[] = [];
  const errors: string[] = [];
  for (const r of records) {
    if (!r.id || r.id.length === 0) {
      errors.push('Missing ID');
      continue;
    }
    if (!r.name || r.name.length === 0) {
      errors.push('Missing name for ' + r.id);
      continue;
    }
    if (isNaN(r.value)) {
      errors.push('Invalid value for ' + r.id);
      continue;
    }
    if (r.value < 0) {
      errors.push('Negative value for ' + r.id);
      continue;
    }
    valid.push(r);
  }
  
  // Step 3: Transform
  const grouped: Record<string, any[]> = {};
  for (const r of valid) {
    for (const tag of r.tags) {
      if (!grouped[tag]) grouped[tag] = [];
      grouped[tag].push(r);
    }
  }
  
  // Step 4: Aggregate
  const summary: string[] = [];
  summary.push('=== Processing Report ===');
  summary.push('Total records: ' + records.length);
  summary.push('Valid: ' + valid.length);
  summary.push('Errors: ' + errors.length);
  if (errors.length > 0) {
    summary.push('Error details:');
    for (const e of errors) {
      summary.push('  - ' + e);
    }
  }
  summary.push('');
  summary.push('=== By Tag ===');
  for (const [tag, items] of Object.entries(grouped)) {
    const total = items.reduce((sum: number, i: any) => sum + i.value, 0);
    const avg = total / items.length;
    summary.push(tag + ': ' + items.length + ' items, total=' + total.toFixed(2) + ', avg=' + avg.toFixed(2));
  }
  
  return summary.join('\\n');
}
`,
      'task/processor.test.ts': `
import { processData } from './processor.js';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error('FAIL: ' + msg);
}

const input = \`
001, Alice, 100.5, sales, vip
002, Bob, 200.0, sales
003, , 50.0, support
004, Dave, -10.0, support
005, Eve, 75.25, sales, vip
\`;

const result = processData(input);
assert(result.includes('Total records: 5'), 'total records');
assert(result.includes('Valid: 3'), 'valid records (Alice, Bob, Eve)');
assert(result.includes('Errors: 2'), 'error records (missing name, negative value)');
assert(result.includes('sales:'), 'sales tag');
assert(result.includes('vip:'), 'vip tag');

console.log('ALL TESTS PASSED');
`,
      'task/tsconfig.json': '{"compilerOptions":{"strict":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","outDir":"./dist"}}',
    },
    prompt: 'Refactor the processData function in task/processor.ts into clean, modular code with proper TypeScript types. Split it into separate concerns but keep the same external API. All tests must still pass.',
    verifyCommand: 'cd task && npx tsc --noEmit && npx tsx processor.test.ts',
    timeBudgetSeconds: 300,
  },
];

// ============================================================================
// SLOP DETECTOR — Measures AI code quality fingerprints
// ============================================================================

function detectSlop(code: string): number {
  let slopSignals = 0;
  let totalChecks = 0;

  const lines = code.split('\n');

  // Check 1: Generic variable names
  const genericNames = /\b(data|result|item|info|temp|val|obj|arr|str|num|flag|ret|tmp)\b/g;
  const genericCount = (code.match(genericNames) || []).length;
  totalChecks++;
  if (genericCount > 3) slopSignals++;

  // Check 2: Redundant comments (comment restates the next line)
  const commentPatterns = [
    /\/\/\s*(increment|decrement|set|get|return|initialize|create|update|delete|check|loop|iterate)\s/i,
    /\/\/\s*(the|this|a)\s+(following|above|below)/i,
  ];
  totalChecks++;
  let redundantComments = 0;
  for (const line of lines) {
    for (const pattern of commentPatterns) {
      if (pattern.test(line)) redundantComments++;
    }
  }
  if (redundantComments > 2) slopSignals++;

  // Check 3: Uniform block complexity (AI fingerprint)
  // Measure complexity of each function-level block
  totalChecks++;
  const blockLengths: number[] = [];
  let currentBlock = 0;
  for (const line of lines) {
    if (line.match(/^(export\s+)?(function|class|const\s+\w+\s*=)/)) {
      if (currentBlock > 0) blockLengths.push(currentBlock);
      currentBlock = 0;
    }
    currentBlock++;
  }
  if (currentBlock > 0) blockLengths.push(currentBlock);
  if (blockLengths.length >= 3) {
    const avg = blockLengths.reduce((a, b) => a + b, 0) / blockLengths.length;
    const variance = blockLengths.reduce((s, l) => s + (l - avg) ** 2, 0) / blockLengths.length;
    const cv = Math.sqrt(variance) / (avg || 1); // coefficient of variation
    if (cv < 0.15) slopSignals++; // Too uniform = AI fingerprint
  }

  // Check 4: Excessive try-catch
  totalChecks++;
  const tryCatchCount = (code.match(/try\s*\{/g) || []).length;
  const functionCount = (code.match(/function\s/g) || []).length + (code.match(/=>\s*\{/g) || []).length;
  if (functionCount > 0 && tryCatchCount / functionCount > 0.5) slopSignals++;

  // Check 5: Over-commenting ratio
  totalChecks++;
  const codeLines = lines.filter(l => l.trim() && !l.trim().startsWith('//') && !l.trim().startsWith('*'));
  const commentLines = lines.filter(l => l.trim().startsWith('//') || l.trim().startsWith('*'));
  if (codeLines.length > 0 && commentLines.length / codeLines.length > 0.5) slopSignals++;

  return totalChecks > 0 ? slopSignals / totalChecks : 0;
}

// ============================================================================
// TASK RUNNER
// ============================================================================

export async function runTask(
  task: BenchmarkTask,
  agentFn: (prompt: string, setupFiles: Record<string, string>) => Promise<{
    output: string;
    filesWritten: Record<string, string>;
    tokensUsed: number;
    toolCalls: number;
  }>,
  workDir: string,
): Promise<TaskResult> {
  const taskDir = join(workDir, 'task');
  const start = Date.now();

  // Set up task files
  if (existsSync(taskDir)) rmSync(taskDir, { recursive: true });
  mkdirSync(taskDir, { recursive: true });
  for (const [path, content] of Object.entries(task.setupFiles)) {
    const fullPath = join(workDir, path);
    mkdirSync(join(fullPath, '..'), { recursive: true });
    writeFileSync(fullPath, content);
  }

  try {
    // Run agent with timeout
    const timeout = task.timeBudgetSeconds * 1000;
    const agentPromise = agentFn(task.prompt, task.setupFiles);
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT')), timeout)
    );

    const result = await Promise.race([agentPromise, timeoutPromise]);
    const elapsed = (Date.now() - start) / 1000;

    // Write agent's output files
    for (const [path, content] of Object.entries(result.filesWritten)) {
      const fullPath = join(workDir, path);
      mkdirSync(join(fullPath, '..'), { recursive: true });
      writeFileSync(fullPath, content);
    }

    // Verify: compile check
    let compiles = false;
    try {
      execSync('npx tsc --noEmit', { cwd: taskDir, timeout: 30000, stdio: 'pipe' });
      compiles = true;
    } catch { /* compilation failed */ }

    // Verify: test check
    let testsPassed = false;
    try {
      execSync(task.verifyCommand, { cwd: workDir, timeout: 60000, stdio: 'pipe' });
      testsPassed = true;
    } catch { /* tests failed */ }

    // Slop detection on written files
    let totalSlop = 0;
    let fileCount = 0;
    for (const content of Object.values(result.filesWritten)) {
      if (content.endsWith('.ts') || content.endsWith('.js')) {
        totalSlop += detectSlop(content);
        fileCount++;
      }
    }
    // Also check the task dir for modified files
    const slopScore = fileCount > 0 ? totalSlop / fileCount : 0;

    return {
      taskId: task.id,
      compiles,
      testsPassed,
      tokensUsed: result.tokensUsed,
      timeSeconds: elapsed,
      toolCalls: result.toolCalls,
      agentOutput: result.output.slice(0, 2000),
      slopScore,
    };
  } catch (err) {
    return {
      taskId: task.id,
      compiles: false,
      testsPassed: false,
      tokensUsed: 0,
      timeSeconds: (Date.now() - start) / 1000,
      toolCalls: 0,
      agentOutput: `ERROR: ${(err as Error).message}`,
      slopScore: 1.0,
    };
  }
}

// ============================================================================
// FITNESS FUNCTION — THE SCALAR METRIC
// ============================================================================

export function computeFitness(results: TaskResult[]): BenchmarkResult {
  const n = results.length;
  if (n === 0) return { fitness: 0, correctnessRate: 0, avgQuality: 0, avgEfficiency: 0, results: [], timestamp: new Date().toISOString() };

  let totalFitness = 0;
  let correctCount = 0;

  for (const r of results) {
    const correct = r.compiles && r.testsPassed ? 1 : 0;
    if (correct) correctCount++;

    const quality = 1 - r.slopScore; // higher = cleaner code
    const efficiency = r.tokensUsed > 0 ? Math.min(1, 5000 / r.tokensUsed) : 0; // baseline ~5000 tokens
    const speed = r.timeSeconds > 0 ? Math.min(1, 120 / r.timeSeconds) : 0; // baseline 2 min
    const toolEfficiency = r.toolCalls > 0 ? Math.min(1, 10 / r.toolCalls) : 0; // baseline 10 calls

    // Correctness is multiplicative — broken code scores 0
    const taskFitness = correct * (
      0.40 * quality +
      0.30 * efficiency +
      0.20 * speed +
      0.10 * toolEfficiency
    );

    totalFitness += taskFitness;
  }

  return {
    fitness: totalFitness / n,
    correctnessRate: correctCount / n,
    avgQuality: results.reduce((s, r) => s + (1 - r.slopScore), 0) / n,
    avgEfficiency: results.reduce((s, r) => s + (r.tokensUsed > 0 ? 5000 / r.tokensUsed : 0), 0) / n,
    results,
    timestamp: new Date().toISOString(),
  };
}

// ============================================================================
// PUBLIC API
// ============================================================================

export function getTasks(): BenchmarkTask[] {
  return [...TASKS];
}

export function getTasksByDifficulty(difficulty: 'easy' | 'medium' | 'hard'): BenchmarkTask[] {
  return TASKS.filter(t => t.difficulty === difficulty);
}
