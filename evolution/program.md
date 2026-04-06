# MaxCode Evolution — Autonomous Agent Improvement

Adapted from Karpathy's autoresearch pattern.
Instead of evolving a neural network, we evolve a coding agent's configuration.

## The Three Primitives

- **program.md** — This file. Human-written. Instructions for the evolution loop.
- **agent-config.ts** — The ONLY file the evolution engine modifies. Contains: system prompt, memory strategy, tool configuration, context budget, model routing.
- **benchmark.ts** — The FROZEN evaluator. Defines coding tasks and scores results. The evolution engine CANNOT modify this.

## What We're Evolving

The `agent-config.ts` file defines the agent's "genome":

1. **System prompt text** — The instructions that shape agent behavior
2. **Memory strategy** — How many memories to retrieve, similarity threshold, decay rate
3. **Context budget** — How to allocate the context window (% for system prompt, history, memory, tools)
4. **Tool ordering** — The order tools appear in the system prompt (affects model attention)
5. **Temperature** — Response randomness
6. **Compaction threshold** — When to summarize/compress conversation history
7. **Anti-slop rules** — Patterns to detect and reject in generated code

## The Ratchet

LOOP FOREVER:
1. Read current best config from `results/apex_config.json`
2. Read `results/results.tsv` to see what's been tried
3. Propose a mutation (change one or more genome parameters)
4. Create git branch `evolution/exp_{n}`
5. Apply the mutation to agent-config.ts
6. Run the benchmark suite (time-boxed to 5 minutes per task)
7. Compute composite fitness score
8. If fitness > current best → merge to main, save new apex
9. If fitness <= current best → git reset --hard, discard
10. Log everything to results.tsv
11. GOTO 1

## The Fitness Function

```
fitness = correctness * compiles * (
  0.40 * codeQuality +      // How clean/idiomatic is the output
  0.30 * efficiency +        // Tokens used (fewer = better)  
  0.20 * taskCompletion +    // Did it actually solve the problem
  0.10 * speed               // Wall clock time
)
```

Where:
- correctness: Does it compile? (binary 0/1)
- compiles: Does `tsc --noEmit` pass? (binary 0/1)
- codeQuality: Measured by slop detection score (0.0 = pure slop, 1.0 = clean)
- efficiency: 1 / (tokens_used / baseline_tokens) — normalized against baseline
- taskCompletion: Did the output match expected behavior? (0.0 - 1.0)
- speed: 1 / (seconds / baseline_seconds) — normalized against baseline

correctness and compiles are MULTIPLICATIVE — if either is 0, total fitness is 0.
This prevents "creative but broken" solutions from surviving.

## Mutation Operators

1. **Prompt mutation** — Use MiniMax to rewrite/refine the system prompt
2. **Parameter tweak** — Small random adjustment to a numeric parameter
3. **Oracle mutation** (20% chance) — Radical rewrite of the system prompt via high-temperature LLM call
4. **Crossover** — Combine parameters from two surviving genomes
5. **Deletion** — Remove a rule or instruction (simplification wins are valuable)

## Logging

Tab-separated `results/results.tsv`:
```
experiment	fitness	correctness	quality	efficiency	status	description
exp_001	0.0000	0/5	0.00	0.00	baseline	initial config
exp_002	0.4521	3/5	0.72	0.65	keep	increased memory retrieval to top-10
exp_003	0.3100	2/5	0.80	0.50	discard	oracle prompt mutation (too abstract)
```

## Constraints

- **Time budget**: 5 minutes per benchmark task, 30 minutes per full suite
- **NEVER modify benchmark.ts** — it's the frozen evaluator
- **NEVER STOP** — run until manually interrupted
- **Log everything** — even crashes and failures
- **Simplicity criterion**: If two configs score equally, prefer the simpler one
