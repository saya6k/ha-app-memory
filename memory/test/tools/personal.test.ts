import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EMBEDDING_DIMENSIONS } from '../../src/config.js';
import { type DbConnection, openDb } from '../../src/db/client.js';
import { replaceManual } from '../../src/db/manuals.js';
import type { EmbeddingClient } from '../../src/embedding/types.js';
import { registerDeleteTool } from '../../src/tools/delete.js';
import { registerGetTool } from '../../src/tools/get.js';
import { registerSaveTool } from '../../src/tools/save.js';
import { registerSearchTool } from '../../src/tools/search.js';
import { registerSimilarTool } from '../../src/tools/similar.js';
import { registerUpdateTool } from '../../src/tools/update.js';
import { META_USER_ID } from '../../src/tools/scope.js';

/**
 * Per-user memory through the tools: what each person (as Home Assistant
 * identifies them in `_meta`) can see and change, and how the one `search`
 * merges facts with documents.
 */

let dir: string;
let db: DbConnection;
let client: Client;
/** Embedding angle per text; anything not listed points at the query. */
let angles: Record<string, number>;

/** A tool call's `_meta` as Home Assistant sends it for a signed-in user. */
function as(userId: string): Record<string, unknown> {
  return { [META_USER_ID]: userId };
}
const asDad = as('u-dad');
const asMina = as('u-mina');

function angled(deg: number): number[] {
  const rad = (deg * Math.PI) / 180;
  const vec = new Array(EMBEDDING_DIMENSIONS).fill(0) as number[];
  vec[0] = Math.cos(rad);
  vec[1] = Math.sin(rad);
  return vec;
}

const embedding: EmbeddingClient = {
  async embed(text) {
    return angled(angles[text] ?? 0);
  },
};

async function call(name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args, _meta: meta });
  const [first] = result.content as { text: string }[];
  return { isError: result.isError === true, text: first?.text ?? '' };
}

async function ok(
  name: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
): Promise<unknown> {
  const result = await call(name, args, meta);
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text);
}

async function save(content: string, meta?: Record<string, unknown>): Promise<string> {
  return ((await ok('save', { content }, meta)) as { id: string }).id;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ha-app-memory-personal-'));
  db = openDb(join(dir, 'facts.sqlite'));
  angles = {};

  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerSearchTool(server, db, embedding);
  registerSaveTool(server, db, embedding);
  registerGetTool(server, db);
  registerUpdateTool(server, db, embedding);
  registerSimilarTool(server, db);
  registerDeleteTool(server, db);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('personal memories', () => {
  it('keeps a fact personal for the signed-in user, and shared when asked or when nobody is', async () => {
    expect(await ok('save', { content: '나는 땅콩 알레르기가 있다' }, asDad)).toMatchObject({
      shared: false,
    });
    expect(
      await ok('save', { content: 'Wi-Fi 비밀번호는 1234', shared: true }, asDad),
    ).toMatchObject({ shared: true });
    expect(await ok('save', { content: '분리수거는 화요일' })).toMatchObject({ shared: true });
  });

  it("shows each person their own facts and the shared ones, never someone else's", async () => {
    await save('dad allergy', asDad);
    await save('mina plan', asMina);
    await save('house wifi');

    const contents = async (meta?: Record<string, unknown>) =>
      ((await ok('search', { query: 'q', limit: 20 }, meta)) as { content: string }[])
        .map((r) => r.content)
        .sort();

    expect(await contents(asDad)).toEqual(['dad allergy', 'house wifi']);
    expect(await contents(asMina)).toEqual(['house wifi', 'mina plan']);
    expect(await contents()).toEqual(['house wifi']);
  });

  it("treats someone else's fact as missing for get, update, delete and similar", async () => {
    const id = await save('dad allergy', asDad);

    for (const [name, args] of [
      ['get', { id }],
      ['update', { id, fact: { content: 'changed' } }],
      ['similar', { id }],
      // Last: as dad it really deletes.
      ['delete', { id }],
    ] as const) {
      const result = await call(name, args, asMina);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toMatch(/Fact not found/);
      if (name === 'get') {
        // Still there for its owner — labelled personal, without exposing the user id.
        const fact = await ok('get', { id }, asDad);
        expect(fact).toMatchObject({ content: 'dad allergy', personal: true });
        expect(fact).not.toHaveProperty('owner');
      } else {
        expect((await call(name, args, asDad)).isError, name).toBe(false);
      }
    }
  });

  it('leaves other people out of similar results', async () => {
    angles = { a: 0, 'dad b': 5, 'mina c': 6 };
    const a = await save('a');
    await save('dad b', asDad);
    await save('mina c', asMina);

    const results = (await ok('similar', { id: a }, asDad)) as { content: string }[];
    expect(results.map((r) => r.content)).toEqual(['dad b']);
  });

  it('ignores a user the model names, for nobody signed in as for someone who is', async () => {
    await save('dad allergy', asDad);

    for (const meta of [undefined, asMina]) {
      const results = (await ok('search', { query: 'q', user: 'dad' }, meta)) as unknown[];
      expect(results).toEqual([]);
    }
  });

  it('ignores an id that is not a non-empty string', async () => {
    for (const value of ['', 42]) {
      expect(await ok('save', { content: 'y' }, { [META_USER_ID]: value })).toMatchObject({
        shared: true,
      });
    }
  });
});

describe('one search over everything', () => {
  function addDocument(owner: string, title: string, angle: number, format: 'pdf' | 'markdown') {
    replaceManual(
      db,
      {
        id: `${owner || 'shared'}-${title}`,
        owner,
        path: `${title}.${format === 'pdf' ? 'pdf' : 'md'}`,
        title,
        format,
        sha256: title,
        size: 1,
        mtimeMs: 1,
        pageCount: 3,
        indexedAt: '',
      },
      [
        {
          page: format === 'pdf' ? 3 : 1,
          section: format === 'pdf' ? undefined : '필터',
          content: `${title} passage`,
          embedding: angled(angle),
        },
      ],
    );
  }

  it('ranks facts, manuals and personal documents together, each labelled', async () => {
    angles = { 'shared fact': 30, 'dad fact': 10 };
    await save('shared fact');
    await save('dad fact', asDad);
    addDocument('', 'Washer', 20, 'pdf');
    addDocument('u-dad', 'Dad notes', 5, 'markdown');
    addDocument('u-mina', 'Mina notes', 1, 'markdown');

    const results = (await ok('search', { query: 'q', limit: 10 }, asDad)) as Record<
      string,
      unknown
    >[];

    expect(results.map((r) => [r.type, r.title ?? r.content])).toEqual([
      ['document', 'Dad notes'],
      ['memory', 'dad fact'],
      ['manual', 'Washer'],
      ['memory', 'shared fact'],
    ]);
    expect(results[0]).toMatchObject({ file: 'Dad notes.md', section: '필터' });
    expect(results[0]).not.toHaveProperty('manualId');
    expect(results[1]).toMatchObject({ personal: true });
    expect(results[2]).toMatchObject({ page: 3 });
    expect(results[2]).not.toHaveProperty('section');
  });

  it('returns facts only when filtering by tag', async () => {
    await ok('save', { content: 'tagged', tags: ['kitchen'] });
    addDocument('', 'Washer', 0, 'pdf');

    const results = (await ok('search', {
      query: 'q',
      filter: { tags: ['kitchen'] },
    })) as { type: string }[];
    expect(results.map((r) => r.type)).toEqual(['memory']);
  });
});
