# CODING TODO — Infrastructure & Implementation
> Generated: 2026-04-05 | Status: ACTIVE
> What needs to be built, in what order, with what dependencies

---

## PHASE 0: FOUNDATION (Do First — Nothing Works Without This)

### 0.1 Project Initialization
- [ ] `npm init` / `package.json` with TypeScript, tsx, esbuild
- [ ] `tsconfig.json` (strict mode, ESM, Node 20+)
- [ ] `.env` with MINIMAX_API_KEY (direct subscription), OLLAMA_URL
- [ ] `.gitignore` (node_modules, dist, .env, results/)
- [ ] `git init` (required for evolution ratchet)

### 0.2 Directory Structure
```
maxcode/
├── src/                          # the reference agent source (ALREADY EXISTS - 1884 files)
├── core/                         # OUR new agent core
│   ├── agent-loop.ts             # Main observe-think-act-validate loop
│   ├── llm-router.ts             # Routes to Architect(pi)/MiniMax(direct)/Ollama(local)
│   ├── tool-executor.ts          # Tool dispatch system
│   └── config.ts                 # Agent configuration types
├── memory/                       # Memory subsystem
│   ├── memory-controller.ts      # Orchestrates all memory tiers
│   ├── working-memory.ts         # Current context / RAM
│   ├── session-memory.ts         # Cross-session facts (port from src/services/SessionMemory)
│   ├── archival-memory.ts        # Vector DB backend (LanceDB)
│   ├── memory-extractor.ts       # Auto-extract facts from conversations
│   ├── memory-decay.ts           # Temporal decay + resurrection
│   └── dream-consolidator.ts     # Sleep-time memory consolidation
├── brains/                       # Multi-brain architecture
│   ├── architect.ts              # your-architect-model — planning & design
│   ├── builder.ts                # minimax-m2.7 — fast code gen
│   ├── critic.ts                 # Separate context code reviewer
│   ├── librarian.ts              # Memory retrieval specialist
│   └── sentinel.ts               # Risk/hallucination detection (local qwen)
├── embeddings/                   # Vector embedding system
│   ├── embedder.ts               # Embedding model interface
│   ├── hyperbolic.ts             # Poincaré ball operations
│   ├── code-quality-space.ts     # Code quality manifold
│   └── similarity.ts             # Cosine + hyperbolic distance
├── evolution/                    # Self-improvement system
│   ├── evolution.ts              # THE MAIN SCRIPT — overnight ratchet
│   ├── benchmark-suite.ts        # Coding task benchmark
│   ├── fitness.ts                # Composite fitness function
│   ├── mutator.ts                # System prompt / config mutations
│   ├── genome.ts                 # Agent configuration genome
│   └── results.ts                # results.tsv manager
├── context/                      # Context engineering
│   ├── context-builder.ts        # Assembles optimal context window
│   ├── token-budget.ts           # Token allocation per section
│   ├── compactor.ts              # Progressive summarization
│   └── jit-tools.ts              # Dynamic tool loading
├── anti-slop/                    # Code quality enforcement
│   ├── slop-detector.ts          # Detect AI fingerprints
│   ├── style-matcher.ts          # Project style conformance
│   └── linter-rules.ts           # Custom anti-slop linter
├── scripts/                      # Utility scripts
│   ├── run-evolution.ts          # Entry point for overnight run
│   ├── benchmark.ts              # Run benchmarks manually
│   └── setup-embeddings.ts       # Download/init embedding models
├── tests/                        # Test suite
│   ├── benchmarks/               # Coding tasks for evolution
│   │   ├── tasks.json            # Task definitions
│   │   ├── easy/                 # Simple refactors, bug fixes
│   │   ├── medium/               # Feature implementation
│   │   └── hard/                 # Architecture decisions
│   └── unit/                     # Unit tests for our code
├── results/                      # Evolution output (gitignored)
│   ├── results.tsv               # Experiment log
│   ├── apex_genome.json          # Best configuration found
│   └── experiments/              # Per-experiment snapshots
├── .pi/                          # Pi harness config (EXISTS)
├── AGENTS.md                     # MaxCode identity & rules
├── RESEARCH-TODO.md              # This file
├── EVOLUTION-TODO.md             # This file  
├── CODING-TODO.md                # THIS FILE
└── AGENTS.md                     # Project rules for the agent
```

### 0.3 Core Dependencies
```json
{
  "dependencies": {
    "@lancedb/lancedb": "latest",      // Local vector DB
    "tiktoken": "latest",               // Token counting
    "tsx": "latest",                    // TypeScript execution
    "zod": "latest",                    // Schema validation
    "dotenv": "latest"                  // Environment variables
  },
  "devDependencies": {
    "typescript": "latest",
    "@types/node": "latest",
    "esbuild": "latest"
  }
}
```

---

## PHASE 1: LLM CLIENT + AGENT LOOP (Week 1)

### 1.1 `core/llm-router.ts` — Multi-Brain LLM Router ✅ BUILT
- [x] Architect → pi.dev harness (subscription, pi manages calls)
- [x] MiniMax M2.7 → direct API (core/minimax-client.ts)
- [x] Ollama → local 3090 (core/ollama-client.ts)
- [x] Role-based routing: architect/builder/critic/sentinel
- [x] Retry with exponential backoff (MiniMax client)
- [ ] Streaming support
- [ ] Token counting per request/response

### 1.2 `core/agent-loop.ts` — The Main Loop
Port the essence of `src/query.ts` (68KB) into a clean, focused loop:
```typescript
while (!done) {
  const context = await contextBuilder.build(task, memory, history);
  const plan = await architect.think(context);
  const actions = await builder.execute(plan);
  const results = await toolExecutor.run(actions);
  const review = await critic.review(results);
  if (review.approved) {
    await memory.commit(results);
    done = review.taskComplete;
  } else {
    history.push({ attempt: results, feedback: review.feedback });
  }
}
```

### 1.3 `core/tool-executor.ts` — Tool System
- [ ] Port tool interface from `src/Tool.ts` (29KB)
- [ ] Implement: bash, read, write, edit, glob, grep
- [ ] Permission system (auto-approve in evolution mode)
- [ ] Tool result truncation (prevent context explosion)

---

## PHASE 2: MEMORY SYSTEM (Week 2)

### 2.1 `memory/working-memory.ts`
- [ ] Fixed-size buffer of recent messages
- [ ] Auto-summarize when >70% of token budget
- [ ] Port logic from `src/services/compact/autoCompact.ts`

### 2.2 `memory/archival-memory.ts` — LanceDB Vector Store
- [ ] Initialize LanceDB at `./memory-store/`
- [ ] Schema: `{ id, text, embedding, timestamp, importance, access_count, domain, source }`
- [ ] Insert: embed text → store vector + metadata
- [ ] Search: embed query → top-k by cosine similarity
- [ ] Use `nomic-embed-text` via Ollama (localhost:11434) for embeddings
- [ ] GPU-accelerated on 3090

### 2.3 `memory/memory-extractor.ts`
- [ ] Port from `src/services/extractMemories/extractMemories.ts`
- [ ] After each conversation turn, extract:
  - User preferences
  - Technical decisions
  - File locations mentioned
  - Error patterns encountered
  - Successful solutions
- [ ] Store extracted facts in archival memory

### 2.4 `memory/memory-decay.ts`
```typescript
interface MemoryEntry {
  id: string;
  text: string;
  embedding: number[];
  base_importance: number;      // 0.0 - 1.0
  last_accessed: Date;
  access_count: number;
  created: Date;
}

function effectiveScore(entry: MemoryEntry): number {
  const daysSinceAccess = daysBetween(entry.last_accessed, now());
  const decayRate = 0.05; // lose 5% per day
  return entry.base_importance * Math.exp(-decayRate * daysSinceAccess) 
         * (1 + Math.log(entry.access_count + 1));
}
```

### 2.5 `memory/memory-controller.ts`
- [ ] Unified interface: `retrieve(query, maxTokens)` → searches all tiers
- [ ] Token budget: memory can use max 20% of context window
- [ ] Dedup: if working memory already has the info, don't retrieve from archival
- [ ] Self-edit tools: `core_memory_append`, `core_memory_replace`, `archival_search`

---

## PHASE 3: EMBEDDINGS + HYPERBOLIC SPACE (Week 3)

### 3.1 `embeddings/embedder.ts`
- [ ] Interface for embedding text → vector
- [ ] Ollama backend: `nomic-embed-text` (768d) via localhost:11434
- [ ] Batch embedding support
- [ ] Caching: don't re-embed the same text

### 3.2 `embeddings/hyperbolic.ts` — Poincaré Ball Operations
Port from researchagent's math, implement in TypeScript:
```typescript
// Poincaré ball model operations
function poincareDistance(u: number[], v: number[]): number;
function exponentialMap(origin: number[], tangent: number[]): number[];
function logarithmicMap(origin: number[], point: number[]): number[];
function geodesicMidpoint(u: number[], v: number[]): number[];
function isInBall(point: number[], curvature: number): boolean;

// Code quality specific
function codeQualityScore(embedding: number[], centroid: number[]): number;
function entailmentConeCheck(parent: number[], child: number[]): boolean;
```

### 3.3 `embeddings/code-quality-space.ts`
- [ ] Maintain a centroid of "known-good" code embeddings
- [ ] Bootstrap: embed the reference source code itself as the "gold standard"
- [ ] On each generated code block: embed → measure distance from centroid
- [ ] Score: 1.0 = at centroid (perfect), 0.0 = at boundary (slop)

---

## PHASE 4: EVOLUTION ENGINE (Week 4)

### 4.1 `evolution/genome.ts` — Agent Configuration
```typescript
interface AgentGenome {
  systemPrompt: string;
  temperature: number;
  maxResponseTokens: number;
  memoryRetrievalK: number;          // top-k memories to retrieve
  memorySimilarityThreshold: number; // min cosine similarity
  memoryBudgetPercent: number;       // % of context for memory
  compactionThreshold: number;       // when to auto-compact
  criticEnabled: boolean;
  toolOrder: string[];                // order tools appear in prompt
  curvature: number;                  // hyperbolic manifold curvature
}
```

### 4.2 `evolution/benchmark-suite.ts`
- [ ] 30 coding tasks across 3 difficulties
- [ ] Each task: description, input files, expected output, test script
- [ ] Example easy: "Fix the TypeScript compilation error in this file"
- [ ] Example medium: "Add pagination to this API endpoint with tests"
- [ ] Example hard: "Refactor this 500-line function into a clean module"
- [ ] 5 "wildcard" tasks that change every generation (prevent overfitting)

### 4.3 `evolution/fitness.ts`
```typescript
function fitness(result: BenchmarkResult): number {
  const correctness = result.testsPass ? 1.0 : 0.0;        // binary
  const compiles = result.tscPass ? 1.0 : 0.0;             // binary
  const efficiency = 1.0 / (result.tokensUsed / 1000);      // fewer tokens = better
  const speed = 1.0 / (result.timeSeconds / 60);            // faster = better
  const quality = result.hyperbolicQualityScore;             // 0.0 - 1.0
  
  // Correctness is king — multiply everything by it
  return correctness * compiles * (
    0.4 * quality +
    0.3 * efficiency +
    0.2 * speed +
    0.1 * (1.0 / result.toolCalls)  // fewer tools = more decisive
  );
}
```

### 4.4 `evolution/evolution.ts` — THE MAIN SCRIPT
```typescript
async function evolve(generations: number, populationSize: number) {
  let bestGenome = loadApex() || defaultGenome();
  let bestFitness = -1;
  
  for (let gen = 1; gen <= generations; gen++) {
    const population = breed(bestGenome, populationSize);
    
    for (const genome of population) {
      const branch = `evolution/gen${gen}_${hash(genome)}`;
      await git.branch(branch);
      
      const fitness = await runBenchmark(genome);
      await logResult(gen, genome, fitness);
      
      if (fitness > bestFitness) {
        bestFitness = fitness;
        bestGenome = genome;
        await git.merge(branch);
        saveApex(bestGenome, bestFitness);
        console.log(`[GEN ${gen}] NEW APEX: ${bestFitness}`);
      } else {
        await git.reset('--hard');
      }
    }
    
    // Oracle mutation: 20% chance of radical system prompt rewrite
    if (Math.random() < 0.2) {
      await oracleMutation(bestGenome);
    }
  }
}
```

---

## PHASE 5: ANTI-SLOP + CONTEXT ENGINEERING (Week 5)

### 5.1 `anti-slop/slop-detector.ts`
- [ ] Regex patterns: over-commenting, generic names, excessive try-catch
- [ ] AST analysis: uniform block complexity, missing idioms
- [ ] Embedding check: distance from project style centroid
- [ ] Score: 0.0 = clean, 1.0 = pure slop
- [ ] Threshold: reject if > 0.3

### 5.2 `context/context-builder.ts`
Implement the formula: `C_opt = P_core + M_short + R_long + T_state`
- [ ] Token budget allocation:
  - P_core (system prompt + rules): 15%
  - M_short (recent history): 35%
  - R_long (retrieved memories): 20%
  - T_state (file content, git status): 20%
  - Response budget: 10%
- [ ] Progressive disclosure: only load what's needed
- [ ] "Lost in the Middle" mitigation: important stuff at start and end

### 5.3 `context/jit-tools.ts`
- [ ] Tool relevance classifier (use local qwen)
- [ ] Given user request → return top-5 relevant tools
- [ ] Only inject those tool definitions into context
- [ ] Estimated savings: 2000-4000 tokens/turn

---

## PHASE 6: MULTI-BRAIN WIRING (Week 6)

### 6.1 Brain Orchestrator
- [ ] Route requests: simple → Builder only, complex → Architect → Builder → Critic
- [ ] Confidence scoring: if Architect is <70% confident, invoke Sentinel
- [ ] Parallel execution where possible (Librarian searches while Architect plans)

### 6.2 Brain Communication Protocol
```typescript
interface BrainMessage {
  from: 'architect' | 'builder' | 'critic' | 'librarian' | 'sentinel';
  to: 'architect' | 'builder' | 'critic' | 'librarian' | 'sentinel';
  type: 'request' | 'response' | 'alert';
  content: string;
  confidence: number;
  metadata: Record<string, unknown>;
}
```

---

## PHASE 7: INTEGRATION WITH PI HARNESS (Week 7)

### 7.1 Pi Extension
- [ ] Create `.pi/extensions/maxcode-brain/` extension
- [ ] Register tools: `evolve`, `benchmark`, `memory_status`, `brain_status`
- [ ] Hook into pi's tool system for seamless integration
- [ ] Custom AGENTS.md with MaxCode identity

### 7.2 AGENTS.md / AGENTS.md
- [ ] Define MaxCode identity, rules, and operational procedures
- [ ] Anti-slop rules baked in
- [ ] Memory management directives
- [ ] Evolution awareness ("I am a self-improving agent")

---

## CRITICAL PATH (What Blocks What)

```
Phase 0 ──→ Phase 1 ──→ Phase 2 ──→ Phase 4
                │              │
                └──→ Phase 3 ──┘
                        │
                        └──→ Phase 5 ──→ Phase 6 ──→ Phase 7
```

- **Phase 0** blocks everything (can't do anything without project setup)
- **Phase 1** (LLM + loop) blocks Phase 2 (memory needs LLM for extraction)
- **Phase 2** (memory) blocks Phase 4 (evolution needs memory to test)
- **Phase 3** (embeddings) is parallel to Phase 2 but needed for Phase 4
- **Phase 5** (anti-slop) needs Phase 3 (embeddings for style matching)
- **Phase 6** (multi-brain) needs everything before it
- **Phase 7** (pi integration) is the final mile

---

## KEY FILES TO STUDY FROM REFERENCE SOURCE (In Priority Order)

1. `src/query.ts` (68KB) — THE agent loop. Read every line.
2. `src/QueryEngine.ts` (46KB) — Query orchestration
3. `src/Tool.ts` (29KB) — Tool interface & dispatch
4. `src/services/compact/autoCompact.ts` — How context compaction works
5. `src/services/extractMemories/extractMemories.ts` — Memory extraction
6. `src/memdir/findRelevantMemories.ts` — Memory retrieval
7. `src/services/SessionMemory/sessionMemory.ts` — Cross-session memory
8. `src/context.ts` (6KB) — Context building
9. `src/query/tokenBudget.ts` — Token budgeting
10. `src/coordinator/coordinatorMode.ts` — Multi-agent coordination
11. `src/utils/swarm/` — Team/swarm spawning
12. `src/services/autoDream/` — Dream consolidation (!!!!)
13. `src/tools/AgentTool/` — Sub-agent creation

---

## ESTIMATED TIMELINE

| Phase | Duration | Effort | Blocker |
|-------|----------|--------|---------|
| 0: Foundation | 2 hours | Setup | None |
| 1: LLM + Loop | 2-3 days | Core | Phase 0 |
| 2: Memory | 3-4 days | Critical | Phase 1 |
| 3: Embeddings | 2-3 days | Parallel | Ollama running |
| 4: Evolution | 3-4 days | The Goal | Phase 2+3 |
| 5: Anti-Slop | 2 days | Polish | Phase 3 |
| 6: Multi-Brain | 3-4 days | Advanced | Phase 1-5 |
| 7: Pi Integration | 1-2 days | Final | Phase 6 |
| **TOTAL** | **~3-4 weeks** | | |

---

## QUICK WINS (Do These NOW)

1. [ ] Read `src/services/autoDream/` — we might already have dream consolidation
2. [ ] Read `src/services/extractMemories/extractMemories.ts` — understand what's already built
3. [ ] Read `src/query/tokenBudget.ts` — understand existing token management
4. [ ] Set up `npm init` + `tsconfig.json` + `.env`
5. [x] ~~Write llm-router.ts~~ DONE — routes to pi/MiniMax/Ollama
6. [ ] Install LanceDB and verify it works with nomic-embed-text
