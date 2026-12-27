import { env } from 'cloudflare:workers';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEpub, Client, makeEnv, resetDb } from './helpers';
import manifest from '../src/atlas/data/text-gazetteer.json';
import * as geo from '../src/atlas/textGazetteer';

const target = 'OEBPS/text/ch1.xhtml';
function fixture() {
  const files = unzipSync(buildEpub());
  files['OEBPS/nav.xhtml'] = strToU8(
    '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">第一章 原理</a></li><li><a href="text/ch2.xhtml">第二章 应用</a></li></ol></nav></body></html>',
  );
  files[target] = strToU8(
    '<html><body><h1>第一章 原理</h1><p>' + '这是第一章的重要历史论证与分析。'.repeat(20) + '</p></body></html>',
  );
  return zipSync(files);
}

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const te = makeEnv();
  const c = new Client(te);
  await c.login('local-ai@example.test');
  const form = new FormData();
  form.set('file', new File([fixture()], 'book.epub'));
  const { book } = (await (await c.fetch('/api/books', { method: 'POST', body: form })).json()) as { book: { id: string } };
  return { te, c, bookId: book.id };
}

describe('DSH local AI prepare/import endpoints', () => {
  it('prepares, validates, imports, and caches mindmap without DEEPSEEK_API_KEY', async () => {
    const { te, c, bookId } = await setup();
    te.env.DEEPSEEK_API_KEY = '';

    const prepRes = await c.fetch(`/api/books/${bookId}/mindmap/prepare`, { method: 'POST', json: { target } });
    expect(prepRes.status).toBe(200);
    const prep = (await prepRes.json()) as { status: string; systemPrompt: string; userPrompt: string; title: string };
    expect(prep.status).toBe('needs_llm');
    expect(prep.systemPrompt.length).toBeGreaterThan(50);

    // Invalid schema rejected with 400 so DSH runner can repair-retry.
    const badRes = await c.fetch(`/api/books/${bookId}/mindmap/import`, {
      method: 'POST',
      json: { target, title: prep.title, content: '{"wrong":true}', model: 'dsh:minimax/minimax-m4' },
    });
    expect(badRes.status).toBe(400);

    const tree = { text: '第一章 原理', children: [{ text: '核心论证', children: [] }] };
    const impRes = await c.fetch(`/api/books/${bookId}/mindmap/import`, {
      method: 'POST',
      json: { target, title: prep.title, content: JSON.stringify(tree), model: 'dsh:minimax/minimax-m4' },
    });
    expect(impRes.status).toBe(200);
    const imp = (await impRes.json()) as { status: string; result: { model: string; tree: unknown } };
    expect(imp.status).toBe('ready');
    expect(imp.result.model).toBe('dsh:minimax/minimax-m4');
    expect(imp.result.tree).toEqual(tree);

    // Web GET immediately sees it, and subsequent prepare short-circuits as ready.
    const webGet = (await (await c.fetch(`/api/books/${bookId}/mindmap?target=${encodeURIComponent(target)}`)).json()) as { status: string };
    expect(webGet.status).toBe('ready');
    const prep2 = (await (await c.fetch(`/api/books/${bookId}/mindmap/prepare`, { method: 'POST', json: { target } })).json()) as { status: string };
    expect(prep2.status).toBe('ready');
  });

  it('prepares, validates, imports, and caches chapter slides without DEEPSEEK_API_KEY', async () => {
    const { te, c, bookId } = await setup();
    te.env.DEEPSEEK_API_KEY = '';

    const prepRes = await c.fetch(`/api/books/${bookId}/slides/prepare`, { method: 'POST', json: { target } });
    expect(prepRes.status).toBe(200);
    const prep = (await prepRes.json()) as { status: string; title: string; parts: string[]; finalSystemPrompt: string };
    expect(prep.status).toBe('needs_llm');
    expect(prep.parts.length).toBeGreaterThanOrEqual(1);
    expect(prep.finalSystemPrompt.length).toBeGreaterThan(50);

    const deck = {
      theme: 'history',
      slides: [{ layout: 'overview', title: '概览', takeaway: '本章核心观点。', items: [{ heading: '要点', text: '详细说明。' }] }],
    };
    const badRes = await c.fetch(`/api/books/${bookId}/slides/import`, {
      method: 'POST',
      json: { target, title: prep.title, content: '{"slides":[]}', model: 'dsh:test/m' },
    });
    expect(badRes.status).toBe(400);

    const impRes = await c.fetch(`/api/books/${bookId}/slides/import`, {
      method: 'POST',
      json: { target, title: prep.title, content: JSON.stringify(deck), model: 'dsh:test/m' },
    });
    expect(impRes.status).toBe(200);
    const imp = (await impRes.json()) as { status: string; result: { theme: string; slides: unknown[] } };
    expect(imp.status).toBe('ready');
    expect(imp.result.theme).toBe('history');
    expect(imp.result.slides).toHaveLength(1);

    const webGet = (await (await c.fetch(`/api/books/${bookId}/slides?target=${encodeURIComponent(target)}`)).json()) as { status: string };
    expect(webGet.status).toBe('ready');
  });

  it('prepares and resolves text-atlas places against R2 gazetteer without DEEPSEEK_API_KEY', async () => {
    const { te, c, bookId } = await setup();
    te.env.DEEPSEEK_API_KEY = '';

    await env.BOOKS.put(manifest.key, 'fixture');
    const row: geo.GeoRecord = ['1798648', '平型关', 113.93333, 39.33333, 'T', 'PASS', '24', '', 'CN', []];
    vi.spyOn(geo, 'gazetteerLookup').mockReturnValue(async () => [row]);

    const passage = '部队行进至平型关一带设伏。';
    const prepRes = await c.fetch(`/api/books/${bookId}/text-atlas/prepare`, {
      method: 'POST',
      json: { text: passage, confirmed: true },
    });
    expect(prepRes.status).toBe(200);
    const prep = (await prepRes.json()) as { status: string; systemPrompt: string };
    expect(prep.status).toBe('needs_llm');

    const bad = await c.fetch(`/api/books/${bookId}/text-atlas/import`, {
      method: 'POST',
      json: { text: passage, confirmed: true, content: 'not json', model: 'dsh:test/m' },
    });
    expect(bad.status).toBe(400);

    const impRes = await c.fetch(`/api/books/${bookId}/text-atlas/import`, {
      method: 'POST',
      json: {
        text: passage,
        confirmed: true,
        model: 'dsh:test/m',
        content: JSON.stringify({
          title: '平型关地形',
          period: '',
          region: '',
          places: [{ name: '平型关', aliases: [], kind: 'pass', country: 'CN' }],
        }),
      },
    });
    expect(impRes.status).toBe(200);
    const imp = (await impRes.json()) as { status: string; map?: { places: Array<{ name: string }>; recognition: { model: string } } };
    expect(imp.status).toBe('ready');
    expect(imp.map?.recognition.model).toBe('dsh:test/m');
    expect(imp.map?.places[0]?.name).toBe('平型关');

    // Another user cannot import into this book.
    const other = new Client(te);
    await other.login('other@example.test');
    expect(
      (await other.fetch(`/api/books/${bookId}/mindmap/prepare`, { method: 'POST', json: { target } })).status,
    ).toBe(404);
  });
});
