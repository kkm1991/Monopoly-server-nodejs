// Resolves the specifier patterns plain Node cannot handle by itself:
//   1. the bare 'vitest' specifier -> the zero-dependency shim
//   2. TypeScript's './x.js' convention  -> the real './x.ts' source
// Both are returned as 'module-typescript' so Node applies its built-in
// type stripping to the sources.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const shimUrl = pathToFileURL(path.resolve(here, 'vitest.ts')).href;
const TS_FORMAT = 'module-typescript';

export function initialize() {}

export async function resolve(specifier, context, next) {
  if (specifier === 'vitest') {
    return { url: shimUrl, shortCircuit: true, format: TS_FORMAT };
  }

  if (specifier.endsWith('.js') && (specifier.startsWith('./') || specifier.startsWith('../'))) {
    const parentPath = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : process.cwd();
    const asTs = path.resolve(parentPath, specifier.slice(0, -3) + '.ts');
    const asJs = path.resolve(parentPath, specifier);
    if (!existsSync(asJs) && existsSync(asTs)) {
      return { url: pathToFileURL(asTs).href, shortCircuit: true, format: TS_FORMAT };
    }
  }

  return next(specifier, context);
}