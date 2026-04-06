// verify-build.mjs — Run TypeScript type-checking to validate the build
// Usage: node verify-build.mjs
import { execSync } from 'child_process';
import { writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = resolve(__dirname);

try {
  const result = execSync('npx tsc --noEmit', { encoding: 'utf-8', cwd: projectDir, timeout: 30000 });
  writeFileSync(resolve(projectDir, 'build-result.txt'), 'SUCCESS\n' + result);
  console.log('✅ Build verification passed');
} catch (err) {
  writeFileSync(resolve(projectDir, 'build-result.txt'), 'FAIL\n' + (err.stdout || '') + '\n' + (err.stderr || '') + '\n' + err.message);
  console.error('❌ Build verification failed — see build-result.txt');
  process.exit(1);
}
