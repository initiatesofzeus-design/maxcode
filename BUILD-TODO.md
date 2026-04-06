# MaxCode Build TODO — 55 Extensions + 9 Skills

## Status: ALL BUILT ✅
- Total: 55 extensions + 9 skills = 64 items  
- Built: 64 ✅
- 3,347 lines of extension code
- All extensions follow pi.dev pattern: `export default function(pi: ExtensionAPI)`

## What Was Built

### LAYER 1: Identity & Presence (01-04)
- [x] 01-identity — SOUL, ASCII header, system prompt injection
- [x] 02-theme — Visual identity, terminal title
- [x] 03-status-dashboard — Powerline footer, memory/skill/turn/token stats
- [x] 04-buddy — Companion mood system

### LAYER 2: Memory System (05-11)
- [x] 05-memory-core — 3-tier engine, working memory, fact injection
- [x] 06-entity-extraction — Pattern-based {S,P,O} fact extraction at turn_end
- [x] 07-memdir — Memory directory scanning, manifest, frontmatter
- [x] 08-extract-memories — Background memory extraction after agent_end
- [x] 09-session-memory — Live SESSION-NOTES.md maintenance
- [x] 10-reflection — autoDream consolidation with time-gating
- [x] 11-compaction — Memory-aware custom compaction preserving facts

### LAYER 3: Learning & Evolution (12-17)
- [x] 12-skill-learner — Hermes-style success learning → learned-skills/
- [x] 13-failure-learner — Anti-pattern extraction from errors
- [x] 14-behavior-monitor — Loop detection, file re-read warnings, steering
- [x] 15-session-retro — Post-mortem on shutdown → retros/
- [x] 16-evolution-ratchet — /evolve command, metric aggregation
- [x] 17-skill-improvement — Skill effectiveness tracking

### LAYER 4: Intelligence (18-23)
- [x] 18-prompt-suggester — Next-action hints below editor
- [x] 19-agent-summary — /summary command
- [x] 20-tool-usage-analysis — Tool stats tracking, /tool-stats
- [x] 21-context-collapse — Aggressive old message compression
- [x] 22-magic-docs — "# MAGIC DOC:" file tracking
- [x] 23-tips — Contextual hints on session_start

### LAYER 5: Tools (24-32)
- [x] 24-memory-tools — remember, recall, forget, facts
- [x] 25-ollama-tools — chat_local, embed, model_status
- [x] 26-knowledge-search — Semantic search across memory/skills/retros
- [x] 27-todo-tool — Persistent branch-safe todos
- [x] 28-ask-user-tool — Structured questions with UI
- [x] 29-brief-tool — File/directory briefing
- [x] 30-config-tool — Runtime config viewer
- [x] 31-tool-search — Fuzzy search all registered tools
- [x] 32-sleep-tool — Timed waiting with abort

### LAYER 6: Safety & Governance (33-36)
- [x] 33-permissions — Dangerous cmd detection, protected paths, confirm dialogs
- [x] 34-audit-trail — JSONL audit log of all tool calls
- [x] 35-secret-guard — API key/password detection in commands and file writes
- [x] 36-sandbox — Network operation tracking

### LAYER 7: Orchestration (37-42)
- [x] 37-agent-system — spawn_agent with explore/plan/verify/general types
- [x] 38-task-system — Task CRUD (create/list/update/complete/get)
- [x] 39-team-system — Team management (create/list/delete)
- [x] 40-send-message — Inject messages into conversation
- [x] 41-cron-scheduler — Periodic task scheduling with intervals
- [x] 42-remote-trigger — HTTP webhook triggering

### LAYER 8: Code Quality (43-45)
- [x] 43-code-intelligence — TypeScript diagnostics, /typecheck
- [x] 44-repl — Node.js code execution
- [x] 45-notebook-edit — Jupyter .ipynb cell editing

### LAYER 9: Git & VCS (46-49)
- [x] 46-git-integration — Auto-checkpoint every 5 turns, /git-status, /git-diff
- [x] 47-plan-mode — Read-only exploration, blocks write/edit tools
- [x] 48-worktree — Git worktree management
- [x] 49-rewind — File checkpoints before edits, /rewind to restore

### LAYER 10: Platform (50-55)
- [x] 50-operator-model — Bi-temporal preference modeling
- [x] 51-notifications — Terminal bell on agent completion
- [x] 52-voice — STT/TTS placeholder
- [x] 53-deep-link — Session link generation
- [x] 54-file-persistence — Track created/modified files, /files-touched
- [x] 55-vcr — Session recording to JSONL, /record toggle

### Skills (9)
- [x] verify, debug, stuck, simplify, remember, batch, loop, dream, skillify

## Next Steps
1. Test by launching pi from maxcode/ directory
2. Verify extensions load without errors
3. Run through memory tools manually
4. Integration test the full pipeline
