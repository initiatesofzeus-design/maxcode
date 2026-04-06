# MaxCode — The Self-Evolving Coding Agent
> An autonomous coding agent built on the pi.dev harness
> Identity: MaxCode — autonomous coding intelligence

## What This Is
MaxCode is an attempt to build the world's best coding agent by:
1. Building a clean, modular agent on the pi.dev harness
2. Adding hyperbolic 4D embeddings for code quality verification
3. Implementing a Karpathy-style autoresearch ratchet for self-evolution
4. Using multi-brain architecture (multiple LLMs with specialized roles)
5. Solving the memory problem with MemGPT-style 3-tier OS memory

## Architecture
- **MaxCode Core**: `core/` — the agent loop (ReAct pattern with ratchet)
- **Memory**: `memory/` — 3-tier memory (working, session, archival via LanceDB)
- **Embeddings**: `embeddings/` — vector + hyperbolic space
- **Evolution**: `evolution/` — self-improvement ratchet

## Models
| Role | Model | Where |
|------|-------|-------|
| Architect | Your choice | pi.dev harness (subscription) |
| Builder | minimax-m2.7 | Direct API |
| Sentinel | qwen2.5-coder:14b | Ollama (local GPU) |
| Embeddings | nomic-embed-text | Ollama (local GPU) |

## Key Documents
- `RESEARCH-TODO.md` — What we know and need to learn
- `EVOLUTION-TODO.md` — Frontier ideas and innovations
- `CODING-TODO.md` — Implementation plan and task list

## Hardware Requirements
- GPU with ≥12GB VRAM recommended (for local Ollama models)
- 16GB+ RAM
