# RESEARCH TODO — What We Know & What We Need to Learn
> Generated: 2026-04-05 | Status: ACTIVE

## 1. WHAT WE ALREADY KNOW (Synthesized from 11 Videos + Codebase Analysis)

### A. The Observe-Think-Act-Validate Loop is Non-Negotiable
Every top agent (the reference agent, Cursor, Devin) uses this pattern. Our reference source already has it in `src/query.ts` (68KB — the main agent loop) and `src/QueryEngine.ts` (46KB — the orchestrator). These are the crown jewels.

### B. Context Engineering > Prompt Engineering
The formula: `C_opt = P_core + M_short + R_long + T_state`
- **P_core**: System prompt + AGENTS.md + rules files
- **M_short**: Working conversation (managed by `src/services/compact/` — auto-compaction exists!)
- **R_long**: Long-term retrieval (memdir, extractMemories, SessionMemory already exist)
- **T_state**: Current tool/system state (file tree, git status, open files)

the reference source already has token budgeting in `src/query/tokenBudget.ts` and context management in `src/context.ts`. We need to understand and enhance these, not reinvent.

### C. Memory Architecture (The #1 Problem to Solve)
From MemGPT/Letta video + AI Memory videos, the answer is a **3-tier OS-like memory**:
| Tier | Reference Location | Enhancement Needed |
|------|----------------------|-------------------|
| **Working Memory (RAM)** | `src/services/compact/` (auto-compact, micro-compact) | Add heartbeat mechanism for self-directed memory edits |
| **Session Memory** | `src/services/SessionMemory/` + `src/services/extractMemories/` | Already extracts memories! Need to add vector search |
| **Archival Memory (Disk)** | `src/memdir/` (findRelevantMemories, memoryScan) | Add vector DB backend (LanceDB local on 3090) |

**KEY INSIGHT**: the reference source already has `extractMemories` that pulls facts from conversations, `memdir` for persistent memory files, and `SessionMemory` for cross-session continuity. The gap is: **no vector embeddings, no semantic search, no self-directed memory editing.**

### D. Karpathy's AutoResearch Ratchet
The pattern: Hypothesize → Branch → Modify → Test → Merge-or-Revert → Log
- Git as research memory (only winning changes survive)
- Time-boxed experiments (5 min max)
- Frozen evaluator (agent can't cheat the metric)
- `results.tsv` prevents repeating failures
**This is exactly what evolution.ts should be.**

### E. DeepSeek's Architectural Innovations (Applicable to Agent Design)
- **Multi-Head Latent Attention**: Compress KV cache → we can compress context similarly
- **GRPO (no critic)**: Self-evaluate by sampling multiple outputs and scoring them relatively
- **Multi-Token Prediction**: Plan ahead, don't just react token-by-token
- **FP8 training**: Use our 3090 efficiently with quantized local models

### F. Anti-Slop Techniques
- Strict TypeScript (already enforced in reference source)
- Two-prompt limit — if it doesn't work in 2 tries, pivot
- Commit-per-change with git reset on failure
- Cross-model review (use a different model to critique)
- Custom linter rules banning AI tropes (`any` types, generic names)

### G. Hermes Agent (Self-Evolving Memory)
- `USER.md` + `MEMORY.md` dual-file architecture
- "Memory Nudge" loop — agent reflects on past to refine memory
- 400+ model compatibility via NOS Portal
- Token tax reduction via high-density markdown summaries
- **Verdict**: Useful concepts but our reference source is more sophisticated. Adopt the Memory Nudge pattern.

### H. Multi-Brain Architecture (Second Brain)
- Not one agent — multiple specialist agents sharing a knowledge graph
- Researcher brain, Strategist brain, Librarian brain, Critic brain
- reference source already has: `src/utils/swarm/` (team spawning), `src/coordinator/` (coordinator mode), `src/tools/AgentTool/` (sub-agent spawning)
- **The infrastructure exists. We need to wire it for multi-brain operation.**

---

## 2. WHAT WE STILL NEED TO RESEARCH

### Priority 1: Embedding Models for 3090
- [ ] Benchmark `nomic-embed-text` (already on Ollama) vs `BGE-M3` vs `gte-Qwen2-7B-instruct`
- [ ] Test `gte-Qwen2-7B-instruct` — best open embedding model as of 2026, fits on 3090
- [ ] Evaluate if code-specific embeddings (StarCoder2 embeddings) improve code search
- [ ] Determine: single embedding model or domain-routed like researchagent's `DynamicResonanceEngine`?

### Priority 2: Hyperbolic 4D Space for Truth Verification
- [ ] Port researchagent's `HyperbolicResonanceEngine` to TypeScript
- [ ] Research: Poincaré ball model vs Lorentz model for code quality embeddings
- [ ] Can we embed code quality in hyperbolic space? (hierarchical nature of code → tree-like → hyperbolic is natural fit)
- [ ] Test: embed "good code" vs "slop code" and measure hyperbolic distance
- [ ] Paper search: "Hyperbolic embeddings for source code" — does this exist?

### Priority 3: Local Vector DB on 3090
- [ ] LanceDB (Rust-based, zero-copy, works great local) vs ChromaDB vs Qdrant
- [ ] LanceDB can run embedded in Node.js via `@lancedb/lancedb` — ideal for TypeScript agent
- [ ] Can we use the 3090 for GPU-accelerated vector search? (FAISS + CUDA)

### Priority 4: The "Frozen Evaluator" Problem
- [ ] What is the scalar metric for "code quality"?
  - Option A: `tsc --noEmit` pass rate + test pass rate + lint score
  - Option B: SWE-bench-style task completion rate
  - Option C: Hyperbolic distance from "ideal code" embeddings
  - Option D: Composite — all of the above weighted
- [ ] Research SWE-bench, HumanEval, MBPP — what benchmarks matter?
- [ ] Can we build a custom benchmark from real coding tasks?

### Priority 5: Context Compaction Algorithms
- [ ] Read `src/services/compact/` thoroughly — The reference has auto-compact, micro-compact, time-based config
- [ ] Research "recursive summarization" — does the reference compact do this already?
- [ ] The "Lost in the Middle" problem — does the reference token budget handle this?
- [ ] Implement "context pressure warning" (from MemGPT) — warn agent when at 70% capacity

### Priority 6: Procedural Memory (Skill Store)
- [ ] The reference has `src/skills/` — how does it store learned procedures?
- [ ] Implement "Curator Agent" that extracts successful multi-step workflows into reusable skills
- [ ] Auto-generate `.cursorrules`-equivalent from successful sessions

### Priority 7: Graph-Augmented Memory (GraphRAG)
- [ ] We have LightRAG at 127.0.0.1:9623 with 2776 docs — can we add a code-specific graph?
- [ ] Research Neo4j vs LightRAG for code entity relationships
- [ ] Entity extraction from code: functions → classes → modules → dependencies → a knowledge graph

### Priority 8: Papers to Find and Read
- [ ] "MemGPT: Towards LLMs as Operating Systems" (Packer et al., 2023)
- [ ] "Voyager: An Open-Ended Embodied Agent with LLMs" (Wang et al., 2023) — procedural memory
- [ ] "Reflexion: Language Agents with Verbal Reinforcement Learning" (Shinn et al., 2023)
- [ ] "LATS: Language Agent Tree Search" (Zhou et al., 2023)
- [ ] Any papers on hyperbolic code embeddings
- [ ] "SWE-agent: Agent-Computer Interfaces Enable Automated SE" (Yang et al., 2024)
- [ ] DeepSeek-R1 technical report (for GRPO details)

---

## 3. COMPETITIVE LANDSCAPE (Know Your Enemy)

| Agent | Strength | Weakness | What We Steal |
|-------|----------|----------|---------------|
| **the reference agent** | We HAVE the source (1884 files) | Locked to Anthropic API | The entire architecture |
| **Cursor** | IDE integration, .cursorrules | Closed source | Rules file pattern |
| **Devin** | Full autonomy, browser + terminal | Expensive, slow | Multi-tool orchestration |
| **Aider** | Git-first workflow, map-reduce | No memory, no agents | Git as memory pattern |
| **SWE-Agent** | Benchmark performance | Research-only | ACI (Agent-Computer Interface) |
| **OpenHands** | Open source Devin alternative | Less polished | Sandbox architecture |
| **Hermes** | Self-evolving memory | General purpose, not code-focused | Memory Nudge loop |

---

## 4. KEY QUESTIONS TO ANSWER

1. **Can we run the reference architecture on pi.dev harness models?** The source uses Anthropic SDK — we need to swap to pi.dev harness-compatible API calls. This is the #1 infrastructure task.
2. **Is your-architect-model + minimax-m2.7 the right dual-model setup?** Opus for hard reasoning, Minimax for fast iteration — this matches the "Plan-Act separation" pattern.
3. **What's the minimum viable memory system?** Start with: memdir + LanceDB vectors + extractMemories pipeline. Don't build GraphRAG until basic memory works.
4. **How do we measure if we're actually getting better?** Need the frozen evaluator. Start with: TypeScript compilation + a curated set of coding tasks.
