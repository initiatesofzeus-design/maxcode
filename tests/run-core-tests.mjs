#!/usr/bin/env node
/**
 * Helper script to run core tests and report results.
 * Usage: node tests/run-core-tests.mjs
 * 
 * This wraps `npx tsx --test tests/core.test.ts` and reports pass/fail.
 */
import { execSync } from 'child_process';

try {
  console.log('=== Running core tests ===');
  const output = execSync('npx tsx --test tests/core.test.ts', {
    cwd: process.cwd(),
    encoding: 'utf-8',
    stdio: 'pipe',
    timeout: 60_000,
  });
  console.log(output);
  console.log('✅ Core tests PASSED');
} catch (err) {
  console.error('❌ Core tests FAILED');
  if (err.stdout) console.log('STDOUT:', err.stdout);
  if (err.stderr) console.error('STDERR:', err.stderr);
  process.exit(1);
}

try {
  console.log('\n=== Running all tests ===');
  const output = execSync('npx tsx --test tests/**/*.test.ts', {
    cwd: process.cwd(),
    encoding: 'utf-8',
    stdio: 'pipe',
    timeout: 120_000,
  });
  console.log(output);
  console.log('✅ All tests PASSED');
} catch (err) {
  console.error('❌ Some tests FAILED');
  if (err.stdout) console.log('STDOUT:', err.stdout);
  if (err.stderr) console.error('STDERR:', err.stderr);
  process.exit(1);
}
