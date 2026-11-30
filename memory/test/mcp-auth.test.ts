import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hasToken, loadOrCreateToken } from '../src/mcp-auth.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ha-app-memory-auth-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('loadOrCreateToken', () => {
  it('creates a token readable only by the add-on, and keeps it across restarts', () => {
    const path = join(dir, 'mcp_token');
    const token = loadOrCreateToken(path);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).toBe(token);
    expect(loadOrCreateToken(path)).toBe(token);
  });

  it('replaces an empty file', () => {
    const path = join(dir, 'mcp_token');
    writeFileSync(path, '\n');
    expect(loadOrCreateToken(path)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('hasToken', () => {
  it('accepts only the exact bearer token', () => {
    expect(hasToken('Bearer secret', 'secret')).toBe(true);
    for (const header of [
      undefined,
      '',
      'secret',
      'Bearer',
      'Bearer secreT',
      'Bearer secret2',
      'Basic secret',
    ]) {
      expect(hasToken(header, 'secret'), String(header)).toBe(false);
    }
  });
});
