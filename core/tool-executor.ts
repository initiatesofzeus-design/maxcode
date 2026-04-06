/**
 * Tool Executor — dispatch system with built-in tools
 *
 * Built-in tools: read_file, write_file, edit_file, bash, grep, glob.
 * Names align with evolution/agent-config.ts TOOL_ORDER.
 *
 * Design: MiniMax returns plain text, not function calls. The agent-loop
 * parses tool calls from JSON blocks in the response and passes them here.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'fs';
import { execSync } from 'child_process';
import { resolve, dirname, relative, join } from 'path';
import { config } from './config.js';
import type { ToolDefinition, ToolParameter, ToolResult } from './types.js';

// ============================================================================
// Output Truncation
// ============================================================================

const MAX_OUTPUT_BYTES = 50_000; // 50KB — prevent context explosion
const TRUNCATION_MSG = '\n\n... [output truncated to 50KB] ...';

function truncate(output: string): string {
  if (output.length <= MAX_OUTPUT_BYTES) return output;
  return output.slice(0, MAX_OUTPUT_BYTES) + TRUNCATION_MSG;
}

// ============================================================================
// Path Sandboxing
// ============================================================================

function safePath(inputPath: string): string {
  const resolved = resolve(config.projectRoot, inputPath);
  const rel = relative(config.projectRoot, resolved);
  if (rel.startsWith('..')) {
    throw new Error(`Path escapes project root: ${inputPath}`);
  }
  return resolved;
}

// ============================================================================
// Helper — build a ToolParameter
// ============================================================================

function param(
  name: string,
  type: ToolParameter['type'],
  description: string,
  required: boolean,
  defaultValue?: unknown,
): ToolParameter {
  const p: ToolParameter = { name, type, description, required };
  if (defaultValue !== undefined) p.default = defaultValue;
  return p;
}

// ============================================================================
// Built-in Tool Definitions
// ============================================================================

const readFileDef: ToolDefinition = {
  name: 'read_file',
  description:
    'Read the contents of a file. Returns numbered lines. Supports offset/limit for large files.',
  parameters: [
    param('path', 'string', 'File path relative to project root', true),
    param('offset', 'number', 'Line number to start reading from (1-indexed)', false),
    param('limit', 'number', 'Maximum number of lines to read', false),
  ],
  timeoutMs: 5_000,
  async execute(args) {
    const filePath = safePath(args.path as string);
    if (!existsSync(filePath)) throw new Error(`File not found: ${args.path}`);

    const content = readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');
    const offset = typeof args.offset === 'number' ? Math.max(1, args.offset) : 1;
    const limit = typeof args.limit === 'number' ? args.limit : lines.length;

    const slice = lines.slice(offset - 1, offset - 1 + limit);
    return truncate(slice.map((line, i) => `${offset + i}: ${line}`).join('\n'));
  },
};

const writeFileDef: ToolDefinition = {
  name: 'write_file',
  description:
    'Write content to a file. Creates the file and parent directories if needed, overwrites if it exists.',
  parameters: [
    param('path', 'string', 'File path relative to project root', true),
    param('content', 'string', 'Content to write', true),
  ],
  timeoutMs: 5_000,
  async execute(args) {
    const filePath = safePath(args.path as string);
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    const content = args.content as string;
    writeFileSync(filePath, content, 'utf-8');
    return `Wrote ${content.length} bytes to ${args.path}`;
  },
};

const editFileDef: ToolDefinition = {
  name: 'edit_file',
  description:
    'Edit a file by replacing an exact text match with new text. The search text must appear exactly once in the file.',
  parameters: [
    param('path', 'string', 'File path relative to project root', true),
    param('search', 'string', 'Exact text to find (must be unique in file)', true),
    param('replace', 'string', 'Replacement text', true),
  ],
  timeoutMs: 5_000,
  async execute(args) {
    const filePath = safePath(args.path as string);
    if (!existsSync(filePath)) throw new Error(`File not found: ${args.path}`);

    const content = readFileSync(filePath, 'utf-8');
    const search = args.search as string;
    const replace = args.replace as string;

    const occurrences = content.split(search).length - 1;
    if (occurrences === 0) throw new Error(`Search text not found in ${args.path}`);
    if (occurrences > 1)
      throw new Error(`Search text found ${occurrences} times in ${args.path} — must be unique`);

    writeFileSync(filePath, content.replace(search, replace), 'utf-8');
    return `Edited ${args.path}: replaced 1 occurrence (${search.length} → ${replace.length} chars)`;
  },
};

const bashDef: ToolDefinition = {
  name: 'bash',
  description:
    'Execute a shell command. Returns stdout and stderr. Use for running tests, git, npm, etc.',
  parameters: [
    param('command', 'string', 'Shell command to execute', true),
    param('timeout', 'number', 'Timeout in seconds (default: 30)', false, 30),
  ],
  timeoutMs: 30_000,
  async execute(args) {
    const command = args.command as string;
    const timeoutSec = typeof args.timeout === 'number' ? args.timeout : 30;
    const timeoutMs = timeoutSec * 1000;

    // Block obviously dangerous commands
    const blocked = ['rm -rf /', 'format ', ':(){', 'mkfs.'];
    for (const pat of blocked) {
      if (command.includes(pat)) throw new Error(`Blocked dangerous command pattern: ${pat}`);
    }

    try {
      const stdout = execSync(command, {
        cwd: config.projectRoot,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return truncate(stdout ?? '');
    } catch (err: unknown) {
      const execErr = err as {
        stdout?: string;
        stderr?: string;
        status?: number;
        message?: string;
      };
      if (
        execErr.message?.includes('ETIMEDOUT') ||
        execErr.message?.includes('timed out')
      ) {
        throw new Error(`Command timed out after ${timeoutSec}s: ${command}`);
      }
      const stdout = execErr.stdout ?? '';
      const stderr = execErr.stderr ?? '';
      const status = execErr.status ?? 1;
      return truncate(`[exit code: ${status}]\n${stdout}\n${stderr}`.trim());
    }
  },
};

const grepDef: ToolDefinition = {
  name: 'grep',
  description:
    'Search file contents for a pattern (regex or literal). Returns matching lines with file paths and line numbers.',
  parameters: [
    param('pattern', 'string', 'Search pattern (literal string or regex)', true),
    param('path', 'string', 'Directory or file to search (default: project root)', false),
    param('glob', 'string', 'Filter files by glob pattern, e.g. "*.ts"', false),
    param('ignoreCase', 'boolean', 'Case-insensitive search (default: false)', false, false),
  ],
  timeoutMs: 10_000,
  async execute(args) {
    const pattern = args.pattern as string;
    const searchPath = args.path ? safePath(args.path as string) : config.projectRoot;
    const ignoreCase = args.ignoreCase === true;

    if (!existsSync(searchPath)) throw new Error(`Search path not found: ${args.path ?? '.'}`);

    const results: string[] = [];
    const maxResults = 100;
    const regex = new RegExp(pattern, ignoreCase ? 'i' : '');

    const skipDirs = new Set([
      'node_modules', '.git', 'dist', '.lancedb', 'memory-store',
    ]);
    const binaryExts = new Set([
      '.png', '.jpg', '.gif', '.ico', '.woff', '.woff2', '.ttf',
      '.zip', '.tar', '.gz', '.exe', '.dll', '.so', '.db',
    ]);

    function searchFile(filePath: string): void {
      const fileName = filePath.split(/[\\/]/).pop() ?? '';

      // Optional glob filter (simple *.ext)
      if (args.glob) {
        const g = args.glob as string;
        if (g.startsWith('*.')) {
          if (!fileName.endsWith(g.slice(1))) return;
        }
      }

      let stat;
      try { stat = statSync(filePath); } catch { return; }
      if (!stat.isFile() || stat.size > 1_000_000) return;
      if (binaryExts.has(fileName.slice(fileName.lastIndexOf('.')))) return;

      try {
        const content = readFileSync(filePath, 'utf-8');
        const lines = content.split('\n');
        const relPath = relative(config.projectRoot, filePath);
        for (let i = 0; i < lines.length; i++) {
          if (results.length >= maxResults) return;
          if (regex.test(lines[i])) {
            const lineStr =
              lines[i].length > 200 ? lines[i].slice(0, 200) + '...' : lines[i];
            results.push(`${relPath}:${i + 1}: ${lineStr}`);
          }
        }
      } catch { /* encoding issue — skip */ }
    }

    function walkDir(dir: string): void {
      if (results.length >= maxResults) return;
      let entries: string[];
      try { entries = readdirSync(dir); } catch { return; }

      for (const entry of entries) {
        if (results.length >= maxResults) return;
        const full = join(dir, entry);
        let s;
        try { s = statSync(full); } catch { continue; }

        if (s.isDirectory()) {
          if (!skipDirs.has(entry)) walkDir(full);
        } else {
          searchFile(full);
        }
      }
    }

    const rootStat = statSync(searchPath);
    if (rootStat.isFile()) {
      searchFile(searchPath);
    } else {
      walkDir(searchPath);
    }

    if (results.length === 0) return 'No matches found.';
    const header = results.length >= maxResults ? `[showing first ${maxResults} matches]\n` : '';
    return truncate(header + results.join('\n'));
  },
};

const globDef: ToolDefinition = {
  name: 'glob',
  description: 'Search for files by glob pattern. Returns matching file paths relative to project root.',
  parameters: [
    param('pattern', 'string', 'Glob pattern, e.g. "*.ts", "**/*.test.ts"', true),
    param('path', 'string', 'Directory to search in (default: project root)', false),
  ],
  timeoutMs: 10_000,
  async execute(args) {
    const pattern = args.pattern as string;
    const searchPath = args.path ? safePath(args.path as string) : config.projectRoot;
    if (!existsSync(searchPath)) throw new Error(`Search path not found: ${args.path ?? '.'}`);

    const results: string[] = [];
    const maxResults = 500;

    // Convert simple glob to regex: *.ts  →  [^/]*\.ts
    //                                **/*.ts → .*\.ts
    const regexStr = pattern
      .replace(/\./g, '\\.')
      .replace(/\*\*/g, '§DOUBLESTAR§')
      .replace(/\*/g, '[^/]*')
      .replace(/§DOUBLESTAR§/g, '.*');
    const regex = new RegExp(`(^|/)${regexStr}$`);

    const skipDirs = new Set([
      'node_modules', '.git', 'dist', '.lancedb', 'memory-store',
    ]);

    function walk(dir: string): void {
      if (results.length >= maxResults) return;
      let entries: string[];
      try { entries = readdirSync(dir); } catch { return; }

      for (const entry of entries) {
        if (results.length >= maxResults) return;
        const full = join(dir, entry);
        let s;
        try { s = statSync(full); } catch { continue; }

        const relPath = relative(config.projectRoot, full).replace(/\\/g, '/');

        if (s.isDirectory()) {
          if (!skipDirs.has(entry)) walk(full);
        } else if (s.isFile()) {
          if (regex.test(relPath) || regex.test(entry)) results.push(relPath);
        }
      }
    }

    walk(searchPath);
    results.sort();

    if (results.length === 0) return 'No files matched.';
    const header = results.length >= maxResults ? `[showing first ${maxResults} matches]\n` : '';
    return header + results.join('\n');
  },
};

// ============================================================================
// All built-in tools in TOOL_ORDER from agent-config.ts
// ============================================================================

const BUILTIN_TOOLS: ToolDefinition[] = [
  readFileDef,
  grepDef,
  globDef,
  bashDef,
  writeFileDef,
  editFileDef,
];

// ============================================================================
// ToolExecutor
// ============================================================================

export class ToolExecutor {
  private tools = new Map<string, ToolDefinition>();

  constructor() {
    for (const tool of BUILTIN_TOOLS) {
      this.register(tool);
    }
  }

  /** Register a tool definition (built-in or custom) */
  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  /** Remove a tool by name */
  unregister(name: string): void {
    this.tools.delete(name);
  }

  /** Whether a tool with this name is registered */
  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Get all registered tool definitions (for building system prompts) */
  getDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  /** Get a single tool definition by name */
  getDefinition(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /**
   * Execute a tool by name.
   *
   * Returns a ToolResult — always resolves, never throws.
   * Failures are captured in result.error.
   */
  async execute(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const start = Date.now();
    const tool = this.tools.get(name);

    if (!tool) {
      return {
        toolName: name,
        success: false,
        output: '',
        error: `Unknown tool: ${name}. Available: ${Array.from(this.tools.keys()).join(', ')}`,
        durationMs: Date.now() - start,
      };
    }

    // Validate required params
    for (const p of tool.parameters) {
      if (p.required && (args[p.name] === undefined || args[p.name] === null)) {
        return {
          toolName: name,
          success: false,
          output: '',
          error: `Missing required parameter: ${p.name}`,
          durationMs: Date.now() - start,
        };
      }
    }

    // Apply defaults
    const resolvedArgs = { ...args };
    for (const p of tool.parameters) {
      if (resolvedArgs[p.name] === undefined && p.default !== undefined) {
        resolvedArgs[p.name] = p.default;
      }
    }

    try {
      // Enforce per-tool timeout using AbortSignal.timeout() pattern
      const timeoutMs = tool.timeoutMs ?? 30_000;
      const output = await Promise.race([
        tool.execute(resolvedArgs),
        new Promise<never>((_, reject) => {
          const signal = AbortSignal.timeout(timeoutMs);
          signal.addEventListener('abort', () => {
            reject(new Error(`Tool '${name}' timed out after ${timeoutMs}ms`));
          });
        }),
      ]);
      return {
        toolName: name,
        success: true,
        output,
        durationMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        toolName: name,
        success: false,
        output: '',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      };
    }
  }

  /**
   * Format all tool definitions into a compact markdown block
   * suitable for inclusion in an LLM system prompt.
   */
  formatForPrompt(): string {
    const lines: string[] = ['## Available Tools', ''];

    for (const def of this.getDefinitions()) {
      lines.push(`### ${def.name}`);
      lines.push(def.description);
      lines.push('Parameters:');
      for (const p of def.parameters) {
        const req = p.required ? '(required)' : '(optional)';
        const dflt = p.default !== undefined ? `, default: ${p.default}` : '';
        lines.push(`  - ${p.name}: ${p.type} ${req} — ${p.description}${dflt}`);
      }
      lines.push('');
    }

    lines.push('To use a tool, respond with a JSON block:');
    lines.push('```json');
    lines.push('{"tool": "tool_name", "args": {"param1": "value1"}}');
    lines.push('```');

    return lines.join('\n');
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _executor: ToolExecutor | null = null;

export function getToolExecutor(): ToolExecutor {
  if (!_executor) _executor = new ToolExecutor();
  return _executor;
}
