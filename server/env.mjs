// Load the application-local .env before importing modules that read process.env.
// Test processes deliberately ignore the developer's real .env file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadDotEnv({ path = join(APP, '.env'), env = process.env, allowInTest = false } = {}) {
  if (!allowInTest && (env.NODE_ENV === 'test' || process.execArgv.includes('--test'))) return false;
  try {
    const text = readFileSync(path, 'utf8');
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && env[key] === undefined) env[key] = value;
    }
    return true;
  } catch {
    return false;
  }
}

loadDotEnv();
