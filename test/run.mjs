// Zero-dependency test runner used when Vitest cannot be installed.
// Runs the TypeScript sources directly with Node's built-in type stripping,
// mapping 'vitest' onto the shim through test/shim/loader.mjs.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.cwd());
const skip = new Set(['node_modules', 'dist', '.test-dist', '.git', 'test-build']);

const collect = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (skip.has(entry.name)) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return collect(full);
    if (entry.name.endsWith('.test.ts')) return [full];
    return [];
  });

const files = collect(root).sort();
for (const file of files) {
  await import(pathToFileURL(file).href);
}

const { runRegisteredTests } = await import(pathToFileURL(path.join(root, 'test/shim/vitest.ts')).href);
const result = await runRegisteredTests();

for (const failure of result.failures) {
  console.log('FAIL ' + failure);
}

console.log('');
console.log('test files : ' + files.length);
console.log('passed     : ' + result.passed);
console.log('failed     : ' + result.failed);

process.exit(result.failed === 0 ? 0 : 1);