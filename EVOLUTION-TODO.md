# EVOLUTION TODO — What We Haven't Thought Of Yet
> Generated: 2026-04-05 | Status: ACTIVE
> Purpose: The frontier. Ideas beyond the obvious. Things that could be groundbreaking.

---

## 1. THE HYPERBOLIC CODE QUALITY MANIFOLD

### The Insight Nobody Has Applied
Code is inherently **hierarchical**: tokens → expressions → statements → functions → modules → packages → systems. Hierarchical structures embed naturally in **hyperbolic space** (trees have exponential growth, exactly matching hyperbolic geometry). Euclidean embeddings waste dimensions forcing flat representations of tree-like data.

### What This Means for MaxCode
- Embed every code change in hyperbolic space using Poincaré ball model
- "Good code" clusters near the origin (low curvature, simple, clear)
- "Slop code" drifts toward the boundary (high curvature, convoluted, over-engineered)
- The **truth axiom**: code quality can be measured as distance from the hyperbolic centroid of "known-good" code
- Evolution engine selects for changes that move the codebase centroid TOWARD the origin

### What Hasn't Been Tried
- **Hyperbolic Code Diffs**: Instead of just diffing text, embed the before/after in hyperbolic space and measure the geodesic. If the geodesic moves toward the boundary → reject the change.
- **Curvature-Adaptive Prompting**: When the agent's recent outputs show increasing curvature (getting more convoluted), automatically inject a "simplify" directive into the system prompt.
- **Entailment Cones for Code**: If function A calls function B, A should be "above" B in the hyperbolic hierarchy. Violations of this (circular deps, god objects) show up as geometric anomalies.

---

## 2. THE MULTI-BRAIN ARCHITECTURE (Beyond Dual)

### Why Dual Isn't Enough
Everyone talks about "planner + executor" or "generator + critic." But human cognition has at minimum:
- **Hippocampus** (memory formation & retrieval)
- **Prefrontal cortex** (planning & reasoning)
- **Basal ganglia** (habit/procedure execution)
- **Amygdala** (risk assessment / "this feels wrong")
- **Cerebellum** (fine motor / code formatting / syntax)

### The MaxCode Brain Architecture
| Brain | Model | Role | Reference Component |
|-------|-------|------|----------------------|
| **Architect** | your-architect-model | High-level design, system thinking, complex reasoning | `src/query.ts` main loop |
| **Builder** | minimax-m2.7 | Fast code generation, file edits, routine tasks | `src/tools/` execution |
| **Critic** | your-architect-model (separate context) | Review every change, find bugs, reject slop | `src/commands/review/` |
| **Librarian** | nomic-embed-text + LanceDB | Memory formation, retrieval, knowledge graph | `src/memdir/` + new vector layer |
| **Sentinel** | Local qwen2.5-coder:14b | Risk assessment, security review, anti-hallucination | New: deliberation engine |

### The Unthought Idea: Brain Disagreement as Signal
When the Architect and Critic disagree, that's not a bug — it's **the most valuable signal**. The disagreement itself should be:
1. Logged as an "uncertainty event"
2. Escalated to the Operator if above a threshold
3. Used to update the evolution fitness function (disagreements that resolve well → the system learns)

---

## 3. THE KARPATHY RATCHET FOR CODE AGENTS

### Why Nobody Has Done This Right
Karpathy's autoresearch works for ML training (scalar metric: val_bpb). For code agents, the metric is harder. But here's the key insight:

**The metric isn't "does the code work" — it's "how efficiently did the agent solve the problem."**

### The MaxCode Ratchet
```
LOOP forever:
  1. Pick a coding task from the benchmark suite
  2. Git branch: `evolution/exp_{n}`
  3. Run the agent with current config (prompt, tools, memory settings)
  4. Measure:
     - Did it compile? (binary)
     - Did tests pass? (binary)
     - Token count used (lower = better)
     - Time taken (lower = better)
     - Number of tool calls (lower = better for same result)
     - Hyperbolic quality score of generated code
  5. Composite score = f(correctness, efficiency, quality)
  6. If score > best_score: merge config changes to main
  7. If score <= best_score: git reset --hard
  8. Log to results.tsv (prevent repeating failures)
  9. Mutate: change system prompt, tool order, memory strategy, model temperature
```

### The Mutation Operators (What Evolves)
- System prompt text (LLM-generated mutations)
- Temperature (0.0 - 1.0)
- Max tokens per response
- Memory retrieval strategy (top-k, similarity threshold)
- Tool ordering in system prompt (does listing tools in different order matter?)
- Context budget allocation (how much for memory vs history vs instructions)
- Which "brain" handles which sub-task

---

## 4. MEMORY TECHNIQUES NOBODY COMBINES

### A. Temporal Decay with Resurrection
Most memory systems either keep everything or delete old stuff. Human memory does something different: **decay with resurrection**. A memory fades over time UNLESS it's accessed, in which case it gets a fresh timestamp and STRENGTHENED importance score.

Implementation:
```typescript
score = base_importance * Math.exp(-decay_rate * days_since_last_access)
// On access: reset days_since_last_access = 0, boost base_importance *= 1.1
```

### B. Dream Consolidation (
The source has `src/services/autoDream/` and `src/tasks/DreamTask/` — **the agent literally "dreams" to consolidate memory**. This is already built but probably under-utilized. We need to:
- [ ] Read these files thoroughly
- [ ] Understand what triggers dreaming
- [ ] Enhance: during "dream," run the memory through the hyperbolic space to detect contradictions
- [ ] Use dream time to compress episodic → semantic memories

### C. Procedural Memory via Git History
Nobody does this: **the git log IS procedural memory**. When the agent successfully completes a task:
1. Extract the sequence of tool calls
2. Generalize it (replace specific file names with patterns)
3. Store as a "procedure" in the skill store
4. Next time a similar task appears, retrieve and adapt the procedure

### D. Contradiction Detection via Hyperbolic Geometry
When two memories are retrieved that contradict each other, their embeddings will point in opposing directions. In hyperbolic space, this shows up as a large geodesic distance despite similar semantic content. Flag these automatically.

---

## 5. THE "ANTI-FINGERPRINT" EVOLUTION

### The Slop Detector
Train a classifier (fine-tune qwen2.5-coder:14b on our 3090) to detect AI-generated code patterns:
- Over-commented code
- Generic variable names (data, result, item)
- Uniform complexity blocks
- Missing language-specific idioms
- Excessive error handling boilerplate

### The Slop Mutator
When the agent generates code that triggers the slop detector:
1. Don't serve it to the user
2. Re-prompt with specific anti-slop instructions
3. Log the slop pattern to prevent future occurrences
4. Adjust the system prompt's anti-slop section

### Self-Improving Code Style
- After every accepted code change, compare the style to the project's existing codebase
- If the new code's "style embedding" is far from the project centroid → flag it
- Gradually build a per-project style model

---

## 6. CONTEXT ENGINEERING INNOVATIONS

### A. Dynamic Tool Loading (JIT Tools)
the reference source lists all tools in the system prompt. This wastes tokens. Instead:
- Start with zero tools in the prompt
- Use a "tool picker" model (fast, local) that analyzes the user's request
- Load only the 3-5 relevant tool definitions into context
- Estimated token savings: 2000-4000 tokens per turn

### B. The "Compression Cascade"
```
Raw conversation (100k tokens)
  → Micro-compact (keeps last N turns, summarizes rest) [50k]
    → Semantic extract (pulls only facts/decisions) [10k]
      → Core memory (permanent, curated) [2k]
```
The reference has micro-compact and auto-compact. We need the semantic extract → core memory pipeline.

### C. Speculative Context Loading
Before the user finishes typing, predict what tools/memories they'll need based on:
- The current file open
- Recent git changes
- Time of day patterns (morning = planning, afternoon = coding, night = debugging)
- The first few characters of their input

---

## 7. THE OVERNIGHT EVOLUTION SCRIPT (evolution.ts)

### What It Must Do
1. **Self-Benchmark**: Run MaxCode against a suite of coding tasks
2. **Self-Mutate**: Evolve system prompts, memory strategies, tool configs
3. **Self-Verify**: Use the frozen evaluator (TypeScript compiler + tests)
4. **Self-Log**: Record every experiment in results.tsv
5. **Self-Improve**: Only merge configurations that beat the current best

### What Makes It Different From researchagent's evolution.py
- Python version evolved prompts for research. This evolves **agent architecture**.
- We're not just mutating text — we're mutating the memory system, tool selection, context allocation
- We use the actual reference source code's infrastructure, not a wrapper
- The fitness function includes code quality metrics, not just "did the LLM say something profound"

### The 3 AM Innovation
While the Operator sleeps, MaxCode should be running experiments like:
- "What if I retrieve 10 memories instead of 5?"
- "What if I use a different compaction threshold?"
- "What if I ask the Critic brain before writing code, not after?"
- "What if I embed the git diff in hyperbolic space before committing?"

---

## 8. THINGS THAT COULD FAIL (Pre-Mortems)

### Failure Mode 1: The Memory Death Spiral
If memory retrieval is too aggressive, the agent spends all its tokens on past context and has no room for actual work. **Mitigation**: Hard token budget for memory (max 20% of context window).

### Failure Mode 2: Evolution Overfitting
The ratchet optimizes for the benchmark suite but makes the agent worse at novel tasks. **Mitigation**: Include "wildcard" tasks that change every generation. Reserve 20% of the benchmark for never-before-seen problems.

### Failure Mode 3: Multi-Brain Latency
If every request goes through 5 brains, the response time becomes unusable. **Mitigation**: Only invoke specialist brains when the Architect's confidence is below a threshold. Most requests should be single-brain.

### Failure Mode 4: Hyperbolic Geometry is Overkill
Maybe Euclidean embeddings work fine for code and the complexity isn't worth it. **Mitigation**: Run A/B experiments early. If hyperbolic doesn't beat Euclidean by >10% on code quality detection, drop it.

---

## 9. THE ULTIMATE AXIOM

> **The best coding agent is not the one that writes the most code. It's the one that writes the least code to solve the problem, remembers why it made every decision, and never repeats a mistake.**

This is what we're building toward. Every feature, every evolution, every memory system should be measured against this axiom.
