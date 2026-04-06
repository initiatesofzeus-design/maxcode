#!/usr/bin/env npx tsx
/**
 * MaxCode Evolution Engine
 * ========================
 * Adapted from Karpathy's autoresearch ratchet pattern.
 * 
 * Instead of evolving a neural network (train.py),
 * we evolve a coding agent's configuration (agent-config.ts).
 * 
 * The frozen evaluator (benchmark.ts) cannot be modified.
 * The agent config is the ONLY thing that changes.
 * 
 * Architecture:
 * - MiniMax M2.7 for mutations + agent execution (direct API)
 * - Ollama for embeddings + sentinel checks (local 3090)
 * - Architect via pi harness for the actual coding tasks (subscription)
 * - Git as research memory (only winning changes survive)
 * 
 * NEVER STOPS until manually interrupted.
 */

import { execSync, exec } from 'child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'fs';
import { join, resolve } from 'path';
import { MiniMaxClient } from '../core/minimax-client.js';
import { OllamaClient } from '../core/ollama-client.js';
import { getTasks, runTask, computeFitness, type BenchmarkResult, type BenchmarkTask } from './benchmark.js';
import {
  SYSTEM_PROMPT, MEMORY_CONFIG, CONTEXT_BUDGET,
  MODEL_ROUTING, TOOL_ORDER, RESPONSE_PARAMS,
  SLOP_PATTERNS, EVOLUTION_META,
} from './agent-config.js';

// ============================================================================
// TYPES
// ============================================================================

interface Genome {
  systemPrompt: string;
  memoryConfig: typeof MEMORY_CONFIG;
  contextBudget: typeof CONTEXT_BUDGET;
  toolOrder: string[];
  responseParams: typeof RESPONSE_PARAMS;
  slopPatterns: typeof SLOP_PATTERNS;
}

interface ExperimentLog {
  experiment: string;
  fitness: number;
  correctness: string;
  quality: number;
  efficiency: number;
  status: 'keep' | 'discard' | 'crash' | 'baseline';
  description: string;
}

// ============================================================================
// CONFIG
// ============================================================================

const ROOT = resolve(import.meta.dirname || '.', '..');
const RESULTS_DIR = join(ROOT, 'results');
const TSV_PATH = join(RESULTS_DIR, 'results.tsv');
const APEX_PATH = join(RESULTS_DIR, 'apex_config.json');
const WORK_DIR = join(ROOT, '.evolution-work');
const ORACLE_MUTATION_RATE = 0.20;
const MAX_EXPERIMENTS = 1000; // Safety valve, but effectively infinite

// ============================================================================
// HELPERS
// ============================================================================

function timestamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function log(msg: string): void {
  const ts = timestamp();
  console.log(`[${ts}] ${msg}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

function git(cmd: string): string {
  try {
    return execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf-8', stdio: 'pipe' }).trim();
  } catch (e) {
    return (e as any).stderr?.toString() || '';
  }
}

function initResultsDir(): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  mkdirSync(WORK_DIR, { recursive: true });
  if (!existsSync(TSV_PATH)) {
    writeFileSync(TSV_PATH, 'experiment\tfitness\tcorrectness\tquality\tefficiency\tstatus\tdescription\n');
  }
}

function logResult(entry: ExperimentLog): void {
  const line = [
    entry.experiment,
    entry.fitness.toFixed(4),
    entry.correctness,
    entry.quality.toFixed(2),
    entry.efficiency.toFixed(2),
    entry.status,
    entry.description,
  ].join('\t');
  appendFileSync(TSV_PATH, line + '\n');
}

function loadApex(): { genome: Genome; fitness: number } | null {
  if (!existsSync(APEX_PATH)) return null;
  try {
    return JSON.parse(readFileSync(APEX_PATH, 'utf-8'));
  } catch {
    return null;
  }
}

function saveApex(genome: Genome, fitness: number): void {
  writeFileSync(APEX_PATH, JSON.stringify({ genome, fitness, timestamp: timestamp() }, null, 2));
}

function readPastResults(): ExperimentLog[] {
  if (!existsSync(TSV_PATH)) return [];
  const lines = readFileSync(TSV_PATH, 'utf-8').split('\n').filter(l => l.trim());
  return lines.slice(1).map(line => {
    const [experiment, fitness, correctness, quality, efficiency, status, ...desc] = line.split('\t');
    return {
      experiment,
      fitness: parseFloat(fitness),
      correctness,
      quality: parseFloat(quality),
      efficiency: parseFloat(efficiency),
      status: status as any,
      description: desc.join('\t'),
    };
  });
}

// ============================================================================
// GENOME OPERATIONS
// ============================================================================

function currentGenome(): Genome {
  return {
    systemPrompt: SYSTEM_PROMPT,
    memoryConfig: { ...MEMORY_CONFIG },
    contextBudget: { ...CONTEXT_BUDGET },
    toolOrder: [...TOOL_ORDER],
    responseParams: { ...RESPONSE_PARAMS },
    slopPatterns: { ...SLOP_PATTERNS },
  };
}

function cloneGenome(g: Genome): Genome {
  return JSON.parse(JSON.stringify(g));
}

// ============================================================================
// MUTATION OPERATORS
// ============================================================================

async function mutatePrompt(genome: Genome, minimax: MiniMaxClient, pastResults: ExperimentLog[]): Promise<{ genome: Genome; description: string }> {
  const mutated = cloneGenome(genome);

  // Build context from past results
  const recentResults = pastResults.slice(-10).map(r =>
    `${r.experiment}: fitness=${r.fitness}, status=${r.status}, desc="${r.description}"`
  ).join('\n');

  const prompt = `You are evolving a coding agent's system prompt. Here is the current prompt:

---
${genome.systemPrompt}
---

Recent experiment results:
${recentResults || '(no results yet)'}

Analyze what's working and what isn't. Then write an IMPROVED version of this system prompt.
Focus on:
1. Making the agent more precise and less verbose
2. Better anti-slop rules based on what's failing
3. Clearer instructions that reduce ambiguity
4. Rules that prevent the agent from overthinking simple tasks

Output ONLY the new system prompt text, nothing else.`;

  const newPrompt = await minimax.chat(
    [{ role: 'user', content: prompt }],
    { temperature: 0.7, maxTokens: 4096 }
  );

  mutated.systemPrompt = newPrompt.trim();
  return { genome: mutated, description: 'prompt mutation via MiniMax analysis' };
}

/**
 * Call Gemini 3.1 Pro via CLI OAuth — the Oracle uses a DIFFERENT model family
 * than the builder (MiniMax) to escape local optima and groupthink.
 */
async function callGeminiOracle(prompt: string): Promise<string> {
  const escaped = prompt.replace(/'/g, "'\''");
  const cmd = `powershell.exe -Command "'Y' | gemini -p '${escaped}' --model gemini-3.1-pro-preview 2>&1"`;
  try {
    const result = execSync(cmd, { encoding: 'utf-8', timeout: 120000 });
    // Filter out stderr noise ("Loaded cached credentials" etc)
    return result.split('\n')
      .filter(l => !l.includes('Loaded cached credentials') && !l.includes('CategoryInfo') && !l.includes('FullyQualifiedErrorId') && !l.includes('At C:\\') && !l.includes('node.exe :') && !l.includes('+ '))
      .join('\n').trim();
  } catch (err) {
    log(`Oracle (Gemini) failed, falling back to MiniMax: ${(err as Error).message}`);
    return ''; // caller handles empty = fallback
  }
}

async function oracleMutation(genome: Genome, minimax: MiniMaxClient): Promise<{ genome: Genome; description: string }> {
  const mutated = cloneGenome(genome);

  const prompt = `You are the Oracle — a divergent thinker whose job is to BREAK assumptions.

Here is a coding agent's current system prompt:
---
${genome.systemPrompt.slice(0, 1500)}
---

Your task: Generate a RADICALLY different system prompt. Do NOT iterate on the existing one.
Instead, think from first principles:
- What if the entire approach is wrong?
- What would a 10x better agent look like?
- What conventions should be violated?
- What's the simplest possible prompt that produces excellent code?

The prompt must be under 500 words, actionable, and unconventional.
It must include anti-slop rules and memory management instructions.
Output ONLY the new system prompt text, nothing else.`;

  // Use Gemini 3.1 Pro (different model family = different blind spots)
  let newPrompt = await callGeminiOracle(prompt);

  // Fallback to MiniMax if Gemini fails
  if (!newPrompt || newPrompt.length < 50) {
    log('Oracle fallback: using MiniMax instead of Gemini');
    newPrompt = await minimax.chat(
      [{ role: 'user', content: prompt }],
      { temperature: 0.95, maxTokens: 2048 }
    );
  }

  mutated.systemPrompt = newPrompt.trim();
  return { genome: mutated, description: 'ORACLE mutation via Gemini 3.1 Pro (radical rewrite)' };
}

function tweakParameter(genome: Genome): { genome: Genome; description: string } {
  const mutated = cloneGenome(genome);
  const mutations: Array<{ apply: () => void; desc: string }> = [
    {
      apply: () => { mutated.memoryConfig.retrievalTopK = clamp(mutated.memoryConfig.retrievalTopK + randInt(-2, 2), 1, 20); },
      desc: `memory retrievalTopK → ${mutated.memoryConfig.retrievalTopK}`,
    },
    {
      apply: () => { mutated.memoryConfig.similarityThreshold = clamp(mutated.memoryConfig.similarityThreshold + randFloat(-0.1, 0.1), 0.3, 0.95); },
      desc: `memory similarityThreshold → ${mutated.memoryConfig.similarityThreshold.toFixed(2)}`,
    },
    {
      apply: () => { mutated.memoryConfig.decayRate = clamp(mutated.memoryConfig.decayRate + randFloat(-0.02, 0.02), 0.01, 0.2); },
      desc: `memory decayRate → ${mutated.memoryConfig.decayRate.toFixed(3)}`,
    },
    {
      apply: () => { mutated.memoryConfig.memoryBudgetPercent = clamp(mutated.memoryConfig.memoryBudgetPercent + randFloat(-0.05, 0.05), 0.05, 0.40); },
      desc: `memory budget → ${(mutated.memoryConfig.memoryBudgetPercent * 100).toFixed(0)}%`,
    },
    {
      apply: () => { mutated.responseParams.temperature = clamp(mutated.responseParams.temperature + randFloat(-0.1, 0.1), 0.0, 1.0); },
      desc: `temperature → ${mutated.responseParams.temperature.toFixed(2)}`,
    },
    {
      apply: () => { mutated.contextBudget.historyPercent = clamp(mutated.contextBudget.historyPercent + randFloat(-0.05, 0.05), 0.15, 0.50); },
      desc: `context history budget → ${(mutated.contextBudget.historyPercent * 100).toFixed(0)}%`,
    },
    {
      apply: () => {
        // Shuffle tool order
        const arr = [...mutated.toolOrder];
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        mutated.toolOrder = arr;
      },
      desc: `tool order shuffled`,
    },
    {
      apply: () => { mutated.slopPatterns.rejectThreshold = clamp(mutated.slopPatterns.rejectThreshold + randFloat(-0.05, 0.05), 0.1, 0.6); },
      desc: `slop reject threshold → ${mutated.slopPatterns.rejectThreshold.toFixed(2)}`,
    },
  ];

  const chosen = mutations[Math.floor(Math.random() * mutations.length)];
  chosen.apply();
  return { genome: mutated, description: chosen.desc };
}

function crossover(a: Genome, b: Genome): { genome: Genome; description: string } {
  const child = cloneGenome(a);
  // Take memory config from b
  if (Math.random() < 0.5) child.memoryConfig = cloneGenome(b).memoryConfig;
  // Take context budget from b
  if (Math.random() < 0.5) child.contextBudget = cloneGenome(b).contextBudget;
  // Take response params from b
  if (Math.random() < 0.5) child.responseParams = cloneGenome(b).responseParams;
  return { genome: child, description: 'crossover of two genomes' };
}

// ============================================================================
// AGENT EXECUTION — Run tasks using the current genome
// ============================================================================

async function executeAgent(
  genome: Genome,
  task: BenchmarkTask,
  minimax: MiniMaxClient,
): Promise<{
  output: string;
  filesWritten: Record<string, string>;
  tokensUsed: number;
  toolCalls: number;
}> {
  // Build the agent prompt with the genome's system prompt
  const setupDescription = Object.entries(task.setupFiles)
    .map(([path, content]) => `### ${path}\n\`\`\`typescript\n${content}\n\`\`\``)
    .join('\n\n');

  const fullPrompt = `${task.prompt}

Here are the current files:

${setupDescription}

Respond with the complete updated file contents. For each file you want to modify, output it in this exact format:

=== FILE: path/to/file.ts ===
\`\`\`typescript
// file contents here
\`\`\`

Only output files that need to change. Do not explain, just output the files.`;

  const response = await minimax.chat(
    [
      { role: 'system', content: genome.systemPrompt },
      { role: 'user', content: fullPrompt },
    ],
    {
      maxTokens: genome.responseParams.maxTokens,
      temperature: genome.responseParams.temperature,
    }
  );

  // Parse output files from response
  const filesWritten: Record<string, string> = {};
  const filePattern = /=== FILE: (.+?) ===\s*```(?:typescript|ts|javascript|js)?\s*\n([\s\S]*?)```/g;
  let match;
  while ((match = filePattern.exec(response)) !== null) {
    filesWritten[match[1].trim()] = match[2].trim();
  }

  // If no files parsed with the pattern, try to detect code blocks
  if (Object.keys(filesWritten).length === 0) {
    // Fallback: try to find any code block and assume it's the main file
    const codeMatch = response.match(/```(?:typescript|ts)?\s*\n([\s\S]*?)```/);
    if (codeMatch) {
      // Find the first .ts file in setupFiles
      const mainFile = Object.keys(task.setupFiles).find(f => f.endsWith('.ts') && !f.endsWith('.test.ts'));
      if (mainFile) {
        filesWritten[mainFile] = codeMatch[1].trim();
      }
    }
  }

  // Rough token estimate
  const tokensUsed = Math.ceil((fullPrompt.length + response.length) / 4);

  return {
    output: response,
    filesWritten,
    tokensUsed,
    toolCalls: 1, // MiniMax is single-shot, not agentic (yet)
  };
}

// ============================================================================
// MAIN EVOLUTION LOOP
// ============================================================================

async function evolve(): Promise<void> {
  log('╔══════════════════════════════════════════════════════╗');
  log('║  MAXCODE EVOLUTION ENGINE — AUTONOMOUS MODE         ║');
  log('║  Adapted from Karpathy autoresearch ratchet         ║');
  log('║  WILL NOT STOP until manually interrupted           ║');
  log('╚══════════════════════════════════════════════════════╝');
  log('');

  initResultsDir();

  const minimax = new MiniMaxClient();
  const ollama = new OllamaClient();

  // Check Ollama is alive
  try {
    const available = await ollama.isModelAvailable('nomic-embed-text');
    log(`Ollama status: ${available ? 'READY' : 'model not found'}`);
  } catch {
    log('WARNING: Ollama not reachable. Embeddings will be unavailable.');
  }

  // Load or initialize state
  let apex = loadApex();
  let bestGenome = apex?.genome ?? currentGenome();
  let bestFitness = apex?.fitness ?? -1;
  const pastResults = readPastResults();
  let experimentNum = pastResults.length;

  log(`Loaded ${pastResults.length} past experiments`);
  log(`Current apex fitness: ${bestFitness >= 0 ? bestFitness.toFixed(4) : 'NONE (will establish baseline)'}`);
  log('');

  // ---- ESTABLISH BASELINE (if needed) ----
  if (bestFitness < 0) {
    log('═══ ESTABLISHING BASELINE ═══');
    const tasks = getTasks();
    const results = [];

    for (const task of tasks) {
      log(`  Running: ${task.id} (${task.difficulty})...`);
      const result = await runTask(task, (prompt, setup) =>
        executeAgent(bestGenome, task, minimax), WORK_DIR);
      results.push(result);
      log(`    ${result.compiles ? '✓' : '✗'} compile | ${result.testsPassed ? '✓' : '✗'} tests | slop=${result.slopScore.toFixed(2)} | ${result.timeSeconds.toFixed(1)}s`);
    }

    const benchmark = computeFitness(results);
    bestFitness = benchmark.fitness;
    saveApex(bestGenome, bestFitness);

    const taskResults = results.map(r => r.compiles && r.testsPassed ? 1 : 0);
    const correctStr = `${taskResults.filter(Boolean).length}/${results.length}`;

    logResult({
      experiment: `exp_${String(++experimentNum).padStart(3, '0')}`,
      fitness: benchmark.fitness,
      correctness: correctStr,
      quality: benchmark.avgQuality,
      efficiency: benchmark.avgEfficiency,
      status: 'baseline',
      description: 'initial baseline config',
    });

    log(`BASELINE FITNESS: ${bestFitness.toFixed(4)} (${correctStr} tasks correct)`);
    log('');
  }

  // ---- EVOLUTION LOOP — NEVER STOPS ----
  for (let i = 0; i < MAX_EXPERIMENTS; i++) {
    const expName = `exp_${String(++experimentNum).padStart(3, '0')}`;
    log(`═══ EXPERIMENT ${expName} ═══`);

    // Plateau detection: if last 5 experiments were all discards, FORCE oracle
    const recentResults = readPastResults();
    const last5 = recentResults.slice(-5);
    const isPlateaued = last5.length >= 5 && last5.every(r => r.status === 'discard');

    // Choose mutation type
    let mutated: { genome: Genome; description: string };
    const rand = Math.random();

    try {
      if (isPlateaued) {
        log('  ⚠ PLATEAU DETECTED — forcing Oracle mutation (Gemini 3.1 Pro)');
        mutated = await oracleMutation(bestGenome, minimax);
      } else if (rand < ORACLE_MUTATION_RATE) {
        log('  Mutation: ORACLE (Gemini 3.1 Pro radical rewrite)');
        mutated = await oracleMutation(bestGenome, minimax);
      } else if (rand < 0.5) {
        log('  Mutation: prompt refinement');
        mutated = await mutatePrompt(bestGenome, minimax, readPastResults());
      } else {
        log('  Mutation: parameter tweak');
        mutated = tweakParameter(bestGenome);
      }

      log(`  Description: ${mutated.description}`);

      // Run benchmark
      const tasks = getTasks();
      const results = [];

      for (const task of tasks) {
        log(`  Task: ${task.id}...`);
        try {
          const result = await runTask(task, (prompt, setup) =>
            executeAgent(mutated.genome, task, minimax), WORK_DIR);
          results.push(result);
          log(`    ${result.compiles ? '✓' : '✗'} compile | ${result.testsPassed ? '✓' : '✗'} tests | slop=${result.slopScore.toFixed(2)} | ${result.timeSeconds.toFixed(1)}s`);
        } catch (err) {
          log(`    CRASH: ${(err as Error).message}`);
          results.push({
            taskId: task.id, compiles: false, testsPassed: false,
            tokensUsed: 0, timeSeconds: 0, toolCalls: 0,
            agentOutput: `CRASH: ${(err as Error).message}`, slopScore: 1.0,
          });
        }
      }

      const benchmark = computeFitness(results);
      const correctCount = results.filter(r => r.compiles && r.testsPassed).length;
      const correctStr = `${correctCount}/${results.length}`;

      // THE RATCHET: keep or discard
      if (benchmark.fitness > bestFitness) {
        bestFitness = benchmark.fitness;
        bestGenome = mutated.genome;
        saveApex(bestGenome, bestFitness);

        logResult({
          experiment: expName, fitness: benchmark.fitness,
          correctness: correctStr, quality: benchmark.avgQuality,
          efficiency: benchmark.avgEfficiency, status: 'keep',
          description: mutated.description,
        });

        log(`  ★ NEW APEX: ${bestFitness.toFixed(4)} (${correctStr} correct)`);
      } else {
        logResult({
          experiment: expName, fitness: benchmark.fitness,
          correctness: correctStr, quality: benchmark.avgQuality,
          efficiency: benchmark.avgEfficiency, status: 'discard',
          description: mutated.description,
        });

        log(`  ✗ DISCARD: ${benchmark.fitness.toFixed(4)} <= ${bestFitness.toFixed(4)}`);
      }

    } catch (err) {
      log(`  CRASH: ${(err as Error).message}`);
      logResult({
        experiment: expName, fitness: 0, correctness: '0/0',
        quality: 0, efficiency: 0, status: 'crash',
        description: `CRASH: ${(err as Error).message}`,
      });
    }

    log('');

    // Small delay between experiments to avoid hammering APIs
    await sleep(2000);
  }

  log('Evolution complete (safety limit reached).');
}

// ============================================================================
// UTILITIES
// ============================================================================

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function randFloat(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randInt(min: number, max: number): number {
  return Math.floor(randFloat(min, max + 1));
}

// ============================================================================
// ENTRY POINT
// ============================================================================

evolve().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
