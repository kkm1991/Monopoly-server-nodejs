// Minimal zero-dependency stand-in for the Vitest API surface used by the M0
// characterization tests. It exists so the suite can be executed and verified
// in environments where devDependencies cannot be installed (sandboxed CI,
// offline review). When Vitest IS installed, this file is ignored entirely -
// the tests import the real 'vitest' package and this module is never loaded.

type TestFn = () => void | Promise<void>;

type Suite = {
  name: string;
  tests: Array<{ name: string; fn: TestFn }>;
  children: Suite[];
};

const root: Suite = { name: '', tests: [], children: [] };
const stack: Suite[] = [root];

export const describe = (name: string, fn: () => void): void => {
  const suite: Suite = { name, tests: [], children: [] };
  stack[stack.length - 1].children.push(suite);
  stack.push(suite);
  try {
    fn();
  } finally {
    stack.pop();
  }
};

export const it = (name: string, fn: TestFn): void => {
  stack[stack.length - 1].tests.push({ name, fn });
};

export const test = it;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (!isObject(a) || !isObject(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;

  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
  }
  return true;
};

export const show = (value: unknown): string => {
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === 'number' && Number.isNaN(v) ? 'NaN' : v));
  } catch {
    return String(value);
  }
};

class AssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssertionError';
  }
}

type Matchers = {
  toBe: (expected: unknown) => void;
  toEqual: (expected: unknown) => void;
  toMatchObject: (expected: unknown) => void;
  toBeNull: () => void;
  toBeUndefined: () => void;
  toBeDefined: () => void;
  toBeTruthy: () => void;
  toBeFalsy: () => void;
  toHaveLength: (n: number) => void;
  toContain: (value: unknown) => void;
  toMatch: (pattern: RegExp) => void;
  toBeGreaterThan: (n: number) => void;
  toBeGreaterThanOrEqual: (n: number) => void;
  toBeLessThan: (n: number) => void;
};

const buildMatchers = (actual: unknown, negate: boolean): Matchers => {
  const check = (pass: boolean, message: string, negatedMessage: string): void => {
    if (negate ? pass : !pass) {
      throw new AssertionError(negate ? negatedMessage : message);
    }
  };

  return {
    toBe: (expected) =>
      check(actual === expected, `expected ${show(actual)} to be ${show(expected)}`, `expected ${show(actual)} not to be ${show(expected)}`),
    toEqual: (expected) =>
      check(deepEqual(actual, expected), `expected ${show(actual)} to equal ${show(expected)}`, `expected ${show(actual)} not to equal ${show(expected)}`),
    toMatchObject: (expected) => {
      const matches = (value: unknown, pattern: unknown): boolean => {
        if (!isObject(value) || !isObject(pattern)) return deepEqual(value, pattern);
        if (Array.isArray(value) !== Array.isArray(pattern)) return false;
        return Object.keys(pattern).every((key) =>
          matches(
            Array.isArray(value) ? (value as any)[Number(key)] : (value as Record<string, unknown>)[key],
            Array.isArray(pattern) ? (pattern as any)[Number(key)] : (pattern as Record<string, unknown>)[key],
          ),
        );
      };
      check(
        matches(actual, expected),
        `expected ${show(actual)} to match object ${show(expected)}`,
        `expected ${show(actual)} not to match object ${show(expected)}`,
      );
    },
    toBeNull: () => check(actual === null, `expected ${show(actual)} to be null`, `expected ${show(actual)} not to be null`),
    toBeUndefined: () => check(actual === undefined, `expected ${show(actual)} to be undefined`, `expected something not to be undefined`),
    toBeDefined: () => check(actual !== undefined, 'expected value to be defined', `expected ${show(actual)} to be undefined`),
    toBeTruthy: () => check(Boolean(actual), `expected ${show(actual)} to be truthy`, `expected ${show(actual)} to be falsy`),
    toBeFalsy: () => check(!actual, `expected ${show(actual)} to be falsy`, `expected ${show(actual)} to be truthy`),
    toHaveLength: (n) =>
      check(
        Array.isArray(actual) ? actual.length === n : isObject(actual) && Object.keys(actual).length === n,
        `expected length ${n} but got ${Array.isArray(actual) ? actual.length : show(actual)}`,
        `expected length not to be ${n}`,
      ),
    toContain: (value) =>
      check(
        Array.isArray(actual) ? actual.includes(value) : String(actual).includes(String(value)),
        `expected ${show(actual)} to contain ${show(value)}`,
        `expected ${show(actual)} not to contain ${show(value)}`,
      ),
    toMatch: (pattern) =>
      check(
        typeof actual === 'string' && pattern.test(actual),
        `expected ${show(actual)} to match ${String(pattern)}`,
        `expected ${show(actual)} not to match ${String(pattern)}`,
      ),
    toBeGreaterThan: (n) => check((actual as number) > n, `expected ${show(actual)} > ${n}`, `expected ${show(actual)} not > ${n}`),
    toBeGreaterThanOrEqual: (n) => check((actual as number) >= n, `expected ${show(actual)} >= ${n}`, `expected ${show(actual)} not >= ${n}`),
    toBeLessThan: (n) => check((actual as number) < n, `expected ${show(actual)} < ${n}`, `expected ${show(actual)} not < ${n}`),
  };
};

export const expect = (actual: unknown): Matchers & { not: Matchers } => ({
  ...buildMatchers(actual, false),
  not: buildMatchers(actual, true),
});

export type RunResult = { passed: number; failed: number; failures: string[] };

export const runRegisteredTests = async (): Promise<RunResult> => {
  let passed = 0;
  const failures: string[] = [];

  const walk = async (suite: Suite, prefix: string): Promise<void> => {
    for (const t of suite.tests) {
      const name = prefix ? `${prefix} > ${t.name}` : t.name;
      try {
        await t.fn();
        passed++;
      } catch (error) {
        failures.push(`${name}\n    ${(error as Error).message}`);
      }
    }
    for (const child of suite.children) {
      const name = prefix ? `${prefix} > ${child.name}` : child.name;
      await walk(child, name);
    }
  };

  await walk(root, '');
  return { passed, failed: failures.length, failures };
};