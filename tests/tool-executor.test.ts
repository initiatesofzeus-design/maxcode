import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { ToolExecutor, getToolExecutor } from '../core/tool-executor.js';
import type { ToolDefinition } from '../core/types.js';

describe('ToolExecutor', () => {
  it('should register built-in tools on construction', () => {
    const executor = new ToolExecutor();
    assert.ok(executor.has('read_file'));
    assert.ok(executor.has('write_file'));
    assert.ok(executor.has('edit_file'));
    assert.ok(executor.has('bash'));
    assert.ok(executor.has('grep'));
    assert.ok(executor.has('glob'));
  });

  it('should return all 6 tool definitions', () => {
    const executor = new ToolExecutor();
    const defs = executor.getDefinitions();
    assert.equal(defs.length, 6);
    const names = defs.map(d => d.name).sort();
    assert.deepEqual(names, ['bash', 'edit_file', 'glob', 'grep', 'read_file', 'write_file']);
  });

  it('should return error for unknown tool', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('nonexistent', {});
    assert.equal(result.success, false);
    assert.ok(result.error?.includes('Unknown tool'));
    assert.equal(result.toolName, 'nonexistent');
  });

  it('should return error for missing required params', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('read_file', {});
    assert.equal(result.success, false);
    assert.ok(result.error?.includes('Missing required parameter'));
  });

  it('should read an existing file', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('read_file', { path: 'package.json' });
    assert.equal(result.success, true);
    assert.ok(result.output.includes('maxcode'));
    assert.ok(result.durationMs >= 0);
  });

  it('should read a file with offset and limit', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('read_file', { path: 'package.json', offset: 2, limit: 3 });
    assert.equal(result.success, true);
    const lines = result.output.split('\n');
    assert.equal(lines.length, 3);
    assert.ok(lines[0].startsWith('2:'));
  });

  it('should fail to read a nonexistent file', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('read_file', { path: 'does-not-exist.txt' });
    assert.equal(result.success, false);
    assert.ok(result.error?.includes('File not found'));
  });

  it('should write and read back a file', async () => {
    const executor = new ToolExecutor();
    const testPath = 'tests/_temp_test_write.txt';
    const content = 'Hello from tool executor test!';

    const writeResult = await executor.execute('write_file', { path: testPath, content });
    assert.equal(writeResult.success, true);
    assert.ok(writeResult.output.includes(String(content.length)));

    const readResult = await executor.execute('read_file', { path: testPath });
    assert.equal(readResult.success, true);
    assert.ok(readResult.output.includes('Hello from tool executor test!'));

    // Clean up
    const { unlinkSync } = await import('fs');
    const { resolve } = await import('path');
    unlinkSync(resolve(process.cwd(), testPath));
  });

  it('should edit a file with search and replace', async () => {
    const executor = new ToolExecutor();
    const testPath = 'tests/_temp_test_edit.txt';

    await executor.execute('write_file', { path: testPath, content: 'line A\nline B\nline C\n' });

    const editResult = await executor.execute('edit_file', {
      path: testPath,
      search: 'line B',
      replace: 'line REPLACED',
    });
    assert.equal(editResult.success, true);
    assert.ok(editResult.output.includes('replaced 1 occurrence'));

    const readResult = await executor.execute('read_file', { path: testPath });
    assert.ok(readResult.output.includes('line REPLACED'));
    assert.ok(!readResult.output.includes('line B'));

    // Clean up
    const { unlinkSync } = await import('fs');
    const { resolve } = await import('path');
    unlinkSync(resolve(process.cwd(), testPath));
  });

  it('should execute a bash command', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('bash', { command: 'echo hello_world' });
    assert.equal(result.success, true);
    assert.ok(result.output.includes('hello_world'));
  });

  it('should handle bash command failure gracefully', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('bash', { command: 'node -e "process.exit(1)"' });
    assert.equal(result.success, true); // non-zero exit is captured, not thrown
    assert.ok(result.output.includes('exit code: 1'));
  });

  it('should grep for a pattern', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('grep', { pattern: 'ToolExecutor', path: 'core/tool-executor.ts' });
    assert.equal(result.success, true);
    assert.ok(result.output.includes('ToolExecutor'));
  });

  it('should glob for files', async () => {
    const executor = new ToolExecutor();
    const result = await executor.execute('glob', { pattern: '*.ts', path: 'core' });
    assert.equal(result.success, true);
    assert.ok(result.output.includes('config.ts'));
    assert.ok(result.output.includes('tool-executor.ts'));
  });

  it('should register custom tools', async () => {
    const executor = new ToolExecutor();
    const custom: ToolDefinition = {
      name: 'custom_test',
      description: 'A test tool',
      parameters: [{ name: 'input', type: 'string', description: 'Input', required: true }],
      timeoutMs: 5000,
      async execute(args) { return `custom: ${args.input}`; },
    };
    executor.register(custom);
    assert.ok(executor.has('custom_test'));

    const result = await executor.execute('custom_test', { input: 'hello' });
    assert.equal(result.success, true);
    assert.equal(result.output, 'custom: hello');
  });

  it('should unregister tools', () => {
    const executor = new ToolExecutor();
    assert.ok(executor.has('bash'));
    executor.unregister('bash');
    assert.ok(!executor.has('bash'));
  });

  it('should format tools for prompt', () => {
    const executor = new ToolExecutor();
    const prompt = executor.formatForPrompt();
    assert.ok(prompt.includes('## Available Tools'));
    assert.ok(prompt.includes('read_file'));
    assert.ok(prompt.includes('{"tool": "tool_name"'));
  });

  it('singleton should return same instance', () => {
    const a = getToolExecutor();
    const b = getToolExecutor();
    assert.equal(a, b);
  });
});
