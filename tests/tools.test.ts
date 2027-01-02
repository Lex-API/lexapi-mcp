import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runTool, SERVER_INSTRUCTIONS } from '../src/server.js';
import { inputSchemaOf, selectTools, tools, type ToolDef } from '../src/tools.js';
import { clientWith, fakeDocument, parseText } from './helpers.js';

const byName = Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, ToolDef>;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Validate args the way the MCP SDK does (defaults applied), then run. */
async function call(name: string, args: Record<string, unknown>, reply: Parameters<typeof clientWith>[0]) {
  const tool = byName[name];
  const parsed = z.object(tool.inputSchema).parse(args);
  const { client, calls } = clientWith(reply);
  const result = await runTool(tool, parsed, client);
  return { result, calls, data: result.isError ? undefined : parseText(result) };
}

describe('tool catalogue', () => {
  it('keeps every v0.2 tool name (renames break user prompts and configs)', () => {
    for (const name of [
      'lex_search', 'lex_get_document', 'lex_get_metadata', 'lex_get_document_by_url', 'lex_recent_documents',
      'lex_cited_by', 'lex_cites', 'lex_citation_network', 'lex_semantic_case_law', 'lex_semantic_legislation',
    ]) expect(byName[name], name).toBeDefined();
  });

  it('covers every public endpoint', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([
      'lex_act_history', 'lex_check_citation', 'lex_citation_network', 'lex_citation_path', 'lex_citation_stats', 'lex_cited_by', 'lex_cites',
      'lex_counterparts', 'lex_create_webhook', 'lex_delete_webhook', 'lex_document_versions', 'lex_export', 'lex_extract_citations',
      'lex_get_document', 'lex_get_document_by_url', 'lex_get_document_version', 'lex_get_documents_batch',
      'lex_get_metadata', 'lex_get_national_document', 'lex_get_webhook', 'lex_info', 'lex_legislation_as_of', 'lex_list_national_documents',
      'lex_list_webhooks', 'lex_national_coverage', 'lex_national_semantic_case_law',
      'lex_national_semantic_legislation', 'lex_recent_documents', 'lex_related', 'lex_research',
      'lex_resolve', 'lex_search', 'lex_semantic_case_law', 'lex_semantic_legislation', 'lex_test_webhook',
      'lex_transposition', 'lex_update_webhook',
    ]);
  });

  it('read-only mode hides only account-changing tools', () => {
    const ro = selectTools({ readOnly: true }).map((t) => t.name);
    expect(ro).not.toContain('lex_create_webhook');
    expect(ro).not.toContain('lex_update_webhook');
    expect(ro).not.toContain('lex_delete_webhook');
    expect(ro).not.toContain('lex_test_webhook');
    expect(ro).not.toContain('lex_extract_citations'); // N8: writes to the shared graph
    expect(ro).toContain('lex_list_webhooks');
    expect(ro).toHaveLength(tools.length - 5);
  });

  it('read-only mode does not name the tools it hides', () => {
    const hidden = tools.filter((t) => t.write).map((t) => t.name);
    const shown = selectTools({ readOnly: true });
    for (const t of shown) {
      const text = `${t.description} ${JSON.stringify(z.toJSONSchema(z.object(t.inputSchema), { io: 'input' }))}`;
      for (const name of hidden) expect(text, t.name).not.toContain(name);
    }
    for (const name of hidden) expect(SERVER_INSTRUCTIONS).not.toContain(name);
    // The full catalogue keeps the pointer.
    expect(byName.lex_cites.description).toContain('lex_extract_citations');
  });

  it('annotates writes honestly', () => {
    for (const t of tools) {
      if (t.write) expect(t.annotations.readOnlyHint, t.name).toBe(false);
      expect(t.annotations.openWorldHint).toBe(true);
    }
    expect(byName.lex_delete_webhook.annotations.destructiveHint).toBe(true);
    expect(byName.lex_update_webhook.annotations.destructiveHint).toBe(true);
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.name.length, t.name).toBeLessThanOrEqual(64);
      expect(typeof t.annotations.destructiveHint, t.name).toBe('boolean');
      // A read-only tool is never destructive.
      if (t.annotations.readOnlyHint) expect(t.annotations.destructiveHint, t.name).toBe(false);
    }
  });

  it('every description states its cost or that it is free (N7: including webhook writes)', () => {
    for (const t of tools) {
      expect(t.description, t.name).toMatch(/[Cc]ost|[Ff]ree/);
    }
  });
});

describe('input validation', () => {
  const ok = (name: string, args: unknown) => inputSchemaOf(byName[name]).safeParse(args).success;

  it('accepts consolidated, corrigendum and lower-case CELEX numbers (v0.2 rejected the first two)', () => {
    expect(ok('lex_get_document', { celexNumber: '02016R0679-20180524' })).toBe(true);
    expect(ok('lex_get_document', { celexNumber: '32013R0952R(04)' })).toBe(true);
    expect(ok('lex_get_document', { celexNumber: '32016r0679' })).toBe(true);
    expect(ok('lex_get_document', { celexNumber: 'CELEX:32016R0679' })).toBe(true);
    expect(ok('lex_get_document', { celexNumber: 'GDPR!' })).toBe(false);
  });

  it('says what a search returns by default, and how to get the version for today', () => {
    const tool = byName.lex_semantic_legislation;
    const schema = z.toJSONSchema(z.object(tool.inputSchema)) as { properties: Record<string, { description?: string }> };
    const asOf = schema.properties.asOf.description ?? '';
    for (const text of [tool.description, SERVER_INSTRUCTIONS]) {
      expect(text).toMatch(/For today's version, pass wording "current"/);
      expect(text).toMatch(/hits carry the indexed text/);
      expect(text).toMatch(/consolidationStatus says whether a newer consolidated version [a-z ]*exists \("unknown" or absent: not established\)/);
      expect(text).not.toMatch(/today's date/);
    }
    expect(asOf).toMatch(/Omitted: the indexed texts/);
    // The version for today is not "current law": consolidated texts are not authentic and some hits stay unresolved.
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    const release = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split(/^## /m).find((s) => s.startsWith('0.6.0 ')) ?? '';
    expect(readme).toMatch(/for today's version pass `wording: "current"` and use only hits with `asOfResolved: true`/);
    expect(release).toMatch(/acts no longer in force are marked inForce: false where their status is known; since-amended or repealed provisions are not marked/);
    for (const text of [tool.description, asOf, SERVER_INSTRUCTIONS, readme, release]) {
      expect(text).not.toMatch(/current law/i);
      expect(text).not.toMatch(/repealed or amended/);
    }
  });

  it('semantic filters are strict: a misspelt key is an error, not a silent no-op', () => {
    expect(ok('lex_semantic_case_law', { query: 'data transfers', filters: { date_from: '2020-01-01', court: 'Court of Justice', case_number: 'C-311/18', ecli: 'ECLI:EU:C:2020:559', date_to: '2024-12-31', language: 'fr' } })).toBe(true);
    expect(ok('lex_semantic_case_law', { query: 'data transfers', filters: { dateFrom: '2020-01-01' } })).toBe(false);
    expect(ok('lex_semantic_legislation', { query: 'own funds', filters: { language: 'de' } })).toBe(true);
    expect(ok('lex_semantic_legislation', { query: 'own funds', filters: { documentType: 'regulation' } })).toBe(false);
  });

  it('a parameter no tool has is an error at the top level too', () => {
    expect(ok('lex_semantic_case_law', { query: 'data transfers', date_to: '2024-12-31' })).toBe(false);
    for (const t of tools) expect(inputSchemaOf(t).safeParse({ notAParameter: 1 }).error?.issues.map((i) => i.code), t.name).toContain('unrecognized_keys');
  });

  it('every parameter has a description', () => {
    const missing: string[] = [];
    // The one exemption: the criteria fields of lex_update_webhook are described
    // on lex_create_webhook, and the parameter says so. Both tools are always
    // listed together (read-only mode hides both).
    const describedElsewhere = (name: string, path: string[]) => name === 'lex_update_webhook' && path[0] === 'searchCriteria';
    expect((byName.lex_update_webhook.inputSchema.searchCriteria as any).description).toMatch(/Same fields as searchCriteria on lex_create_webhook, described there/);
    expect(Boolean(byName.lex_create_webhook.write)).toBe(Boolean(byName.lex_update_webhook.write));
    const walk = (name: string, path: string[], s: any) => {
      for (const [k, v] of Object.entries<any>(s?.properties ?? {})) {
        if (!v.description && !describedElsewhere(name, path)) missing.push(`${name}.${[...path, k].join('.')}`);
        walk(name, [...path, k], v);
      }
      // Nested objects behind a union (e.g. criteria | null) count too.
      for (const alt of s?.anyOf ?? []) walk(name, path, alt);
    };
    for (const t of tools) walk(t.name, [], z.toJSONSchema(z.object(t.inputSchema), { io: 'input' }));
    expect(missing).toEqual([]);
  });

  it('validates asOf as a date', () => {
    expect(ok('lex_semantic_legislation', { query: 'own funds', asOf: '2019-06-01' })).toBe(true);
    expect(ok('lex_semantic_legislation', { query: 'own funds', asOf: '1 June 2019' })).toBe(false);
  });

  it('rejects removed / unknown enum values', () => {
    expect(ok('lex_search', { documentType: 'opinion-act' })).toBe(false); // removed from the API
    expect(ok('lex_search', { documentType: ['staff-working-document', 'judgment'] })).toBe(true);
    expect(ok('lex_cited_by', { celexNumber: '32008R1272', citationType: 'corrigendum' })).toBe(true);
    expect(ok('lex_semantic_case_law', { query: 'abc', language: 'hu' })).toBe(false); // not in the semantic index
  });
});

describe('lex_search', () => {
  it('forwards the filters and shapes hits compactly', async () => {
    const { calls, data } = await call('lex_search', { query: 'artificial intelligence', documentType: ['regulation'], procedure: 'ordinary', month: 3, year: 2024 }, () => ({
      body: {
        searchParameters: {},
        totalResults: 12,
        totalPages: 2,
        pagesFetched: 1,
        resultCount: 1,
        results: [{
          celexNumber: '32024R1689', celex: '32024R1689', title: 'Regulation (EU) 2024/1689 …', form: 'Regulation',
          documentType: 'Regulation', documentTypeCode: 'regulation', date: '2024-06-13', dateOfDocumentISO: '2024-06-13',
          author: 'European Parliament, Council', availableLanguages: Array(24).fill('XX'), url: 'https://eur-lex.europa.eu/x',
        }],
        subscription: { tier: 'FREE' },
        usage: { current: 3 },
        credits: { remaining: 497, limit: 500 },
        fetchedAt: '2026-10-26T10:00:00.000Z',
      },
      headers: { 'x-search-source': 'soap', 'x-search-cache': 'miss' },
    }));
    expect(calls[0].body).toEqual({ query: 'artificial intelligence', documentType: ['regulation'], procedure: 'ordinary', month: 3, year: 2024, maxPages: 1 });
    expect(data.results[0]).toEqual({
      celex: '32024R1689', title: 'Regulation (EU) 2024/1689 …', type: 'regulation', date: '2024-06-13',
      author: 'European Parliament, Council', url: 'https://eur-lex.europa.eu/x',
    });
    expect(data.source).toBe('soap');
    expect(data).not.toHaveProperty('subscription');
    expect(data).not.toHaveProperty('usage');
    expect(data).not.toHaveProperty('notice');
  });

  it('passes the zero-result hint and adds a low-credit notice', async () => {
    const { data } = await call('lex_search', { query: 'x y z' }, () => ({
      body: { totalResults: 0, results: [], hint: 'No results. EUR-Lex keyword search is literal …', credits: { remaining: 12, limit: 500, resetsAt: '2026-11-01T00:00:00.000Z' } },
    }));
    expect(data.hint).toMatch(/literal/);
    expect(data.notice).toBe('LexAPI credit pool is low: 12 of 500 credits left (resets 2026-11-01T00:00:00.000Z).');
  });
});

describe('lex_get_document', () => {
  it('normalises the CELEX and passes language / acceptLanguages', async () => {
    const { calls } = await call('lex_get_document', { celexNumber: 'celex:62019tj0001', language: 'de', acceptLanguages: ['fr'] }, () => ({ body: { success: true, document: fakeDocument() } }));
    expect(calls[0].body).toEqual({ celexNumber: '62019TJ0001', language: 'de', acceptLanguages: ['fr'] });
  });

  it('articleId alone asks the API for metadata + that article only', async () => {
    const { calls, data } = await call('lex_get_document', { celexNumber: '32016R0679', articleId: '17' }, () => ({
      body: { success: true, document: fakeDocument(1) },
    }));
    expect(calls[0].body).toEqual({ celexNumber: '32016R0679', articleId: '17', include: ['metadata', 'articles'] });
    expect(data.content.articles).toHaveLength(1);
  });

  it('says so when articleId matched nothing (the API answers articles: [])', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '32016R0679', articleId: '999' }, () => ({
      body: { success: true, document: { ...fakeDocument(0), content: { articles: [] } } },
    }));
    expect(data.note).toMatch(/No article matched articleId "999"/);
  });

  it('returns a small document whole, without the duplicate fullText', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, document: fakeDocument(3, 100) },
      headers: { 'x-source': 'corpus' },
    }));
    expect(data.celex).toBe('32016R0679');
    expect(data.source).toBe('corpus');
    expect(data.url).toMatch(/TXT\/HTML/);
    expect(data.content.articles).toHaveLength(3);
    expect(data.content.recitals).toHaveLength(1);
    expect(data.content).not.toHaveProperty('fullText');
    expect(data).not.toHaveProperty('textAvailability'); // {available:true} is noise
    expect(data).not.toHaveProperty('celexNumber');
    expect(data).not.toHaveProperty('dateOfDocument'); // ISO twin present
  });

  it('outlines a large document and says how to read it', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, document: fakeDocument(99, 2000) },
    }));
    expect(data.content.articles).toHaveLength(99);
    expect(data.content.articles[0]).toEqual({ id: 'art_1', number: 'Article 1', title: 'Title 1' });
    expect(data.content.sections[0]).toMatchObject({ number: 'I', articles: 'art_1–art_99' });
    expect(data.note).toMatch(/Outline only/);
    expect(data.note).toMatch(/articleId/);
  });

  it('view "full" truncates at maxChars and gives the offset to continue', async () => {
    const reply = () => ({ body: { success: true, document: fakeDocument(10, 3000) } });
    const first = await call('lex_get_document', { celexNumber: '32016R0679', view: 'full', maxChars: 10000 }, reply);
    expect(first.data.content.articles.length).toBeLessThan(10);
    const m = /offset=(\d+)/.exec(first.data.note);
    expect(m).not.toBeNull();
    const second = await call('lex_get_document', { celexNumber: '32016R0679', view: 'full', maxChars: 10000, offset: Number(m![1]) }, reply);
    expect(second.data.content.articles[0].id).toBe(`art_${first.data.content.articles.length + 1}`);
  });

  it('include ["paragraphs"] asks the API for the ruling too, and returns both', async () => {
    const reply = () => ({
      body: { document: { celex: '62021CJ0300', content: { paragraphs: [{ number: 60, text: 'Costs …' }], operativePart: 'On those grounds, … hereby rules: 1. …' } } },
    });
    const { calls, data } = await call('lex_get_document', { celexNumber: '62021CJ0300', include: ['paragraphs'] }, reply);
    expect(calls[0].body).toMatchObject({ include: ['paragraphs', 'operativePart'] });
    expect(data.content).toEqual({ operativePart: 'On those grounds, … hereby rules: 1. …', paragraphs: [{ number: 60, text: 'Costs …' }] });
    const alone = await call('lex_get_document', { celexNumber: '62021CJ0300', include: ['operativePart'] }, reply);
    expect(alone.calls[0].body).toMatchObject({ include: ['operativePart'] });
    expect(alone.data.content).toEqual({ operativePart: 'On those grounds, … hereby rules: 1. …' });
  });

  it('include ["metadata"] returns no body', async () => {
    const { calls, data } = await call('lex_get_document', { celexNumber: '32016R0679', include: ['metadata'] }, () => ({
      body: { success: true, document: { ...fakeDocument(), content: undefined } },
    }));
    expect(calls[0].body).toMatchObject({ include: ['metadata'] });
    expect(data).not.toHaveProperty('content');
  });

  it('keeps textAvailability and the consolidated pointer when there is no text', async () => {
    const ta = {
      available: false, reason: 'too_large', retryable: false, availableLanguages: null, source: 'parse-worker',
      latestConsolidated: { celex: '02008R1272-20260701', date: '2026-07-01', source: 'cellar' },
    };
    const { data } = await call('lex_get_document', { celexNumber: '32008R1272' }, () => ({
      body: { success: true, document: { ...fakeDocument(), celex: '32008R1272', content: null, textAvailability: ta } },
    }));
    expect(data.content).toBeNull();
    expect(data.textAvailability).toEqual(ta); // verbatim: null languages ≠ []
  });

  it('labels a consolidated CELEX and names the authentic act', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '02016R0679-20160504' }, () => ({
      body: { success: true, document: fakeDocument(2, 50, { celex: '02016R0679-20160504' }) },
    }));
    expect(data.consolidated).toBe(true);
    expect(data.baseCelex).toBe('32016R0679');
    expect(data.consolidatedAsOf).toBe('2016-05-04');
    expect(data.consolidatedNote).toMatch(/not the authentic text/);
  });

  it('surfaces the language fallback labels', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '62019TJ0001', language: 'en', acceptLanguages: 'any' }, () => ({
      body: { success: true, document: fakeDocument(1, 10, { language: 'fr', languageRequested: 'en', languageFallback: 'fr', titleLanguage: 'fr' }) },
    }));
    expect(data).toMatchObject({ language: 'fr', languageRequested: 'en', languageFallback: 'fr', titleLanguage: 'fr' });
  });
});

describe('lex_get_documents_batch / lex_get_metadata / lex_get_document_by_url', () => {
  it('B1: batch + articleId returns the article text, not an outline', async () => {
    const { data } = await call('lex_get_documents_batch', { celexNumbers: ['32016R0679', '32018R1725'], articleId: '5' }, () => ({
      body: { success: true, requested: 2, processed: 2, successful: 2, failed: 0, documents: [fakeDocument(1, 3000), fakeDocument(1, 3000, { celex: '32018R1725' })], errors: [] },
    }));
    for (const d of data.documents) {
      expect(d.content.articles[0].content).toMatch(/^x+/);
      expect(d.note ?? '').not.toMatch(/Outline only/);
    }
  });

  it('B1: batch + include returns those parts', async () => {
    const { data } = await call('lex_get_documents_batch', { celexNumbers: ['32016R0679'], include: ['articles'] }, () => ({
      body: { success: true, documents: [fakeDocument(3, 100)], errors: [] },
    }));
    expect(data.documents[0].content.articles[0]).toHaveProperty('content');
  });

  it('N6: batch output stays within the shared maxChars budget', async () => {
    const docs = Array.from({ length: 40 }, (_, i) => fakeDocument(20, 2000, { celex: `3201${i}R0001` }));
    const { data } = await call('lex_get_documents_batch', { celexNumbers: docs.map((d) => d.celex), include: ['articles'], maxChars: 20_000 }, () => ({
      body: { success: true, documents: docs, errors: [] },
    }));
    // Per-document share is maxChars / n = 500 characters of body items; allow
    // only the JSON framing of one clipped article on top of that.
    const per = 20_000 / 40;
    for (const d of data.documents) {
      const items = (d.content?.articles ?? []) as unknown[];
      const itemChars = items.reduce((n: number, it) => n + JSON.stringify(it).length, 0);
      expect(itemChars).toBeLessThanOrEqual(per + 80);
    }
    const total = data.documents.reduce((n: number, d: any) => n + JSON.stringify(d.content?.articles ?? []).length, 0);
    expect(total).toBeLessThanOrEqual(20_000 + 40 * 80);
  });


  it('batch: normalises CELEX numbers, outlines by default, keeps errors', async () => {
    const { calls, data } = await call('lex_get_documents_batch', { celexNumbers: ['32016r0679', '62018CJ0311'] }, () => ({
      body: {
        success: true, requested: 2, processed: 2, successful: 1, failed: 1, textUnavailable: 0,
        documents: [fakeDocument(2)],
        errors: [{ celexNumber: '62018CJ0311', error: 'TIMEOUT', message: 'timed out' }],
      },
    }));
    expect(calls[0].body).toEqual({ celexNumbers: ['32016R0679', '62018CJ0311'] });
    expect(data.documents[0].content.articles[0]).not.toHaveProperty('content');
    expect(data.errors).toHaveLength(1);
  });

  it('metadata: compact, with the source', async () => {
    const { calls, data } = await call('lex_get_metadata', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, metadata: { ...fakeDocument(), content: undefined } },
      headers: { 'x-source': 'cellar' },
    }));
    expect(calls[0].url.pathname).toBe('/api/v1/documents/metadata');
    expect(data).toMatchObject({ celex: '32016R0679', source: 'cellar', documentType: 'Regulation' });
    expect(data).not.toHaveProperty('content');
  });

  it('by URL: forwards selection and echoes the extracted CELEX', async () => {
    const url = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32016R0679';
    const { calls, data } = await call('lex_get_document_by_url', { url, articleId: '5' }, () => ({
      body: { success: true, sourceUrl: url, extractedCelex: '32016R0679', document: fakeDocument(1) },
    }));
    expect(calls[0].body).toEqual({ url, articleId: '5', include: ['metadata', 'articles'] });
    expect(data.extractedCelex).toBe('32016R0679');
  });
});

describe('lex_recent_documents', () => {
  it('sends query parameters with the cheaper default limit', async () => {
    const { calls, data } = await call('lex_recent_documents', { days: 3, documentType: 'judgment' }, () => ({
      body: { success: true, parameters: { dateFrom: '2026-10-23', dateTo: '2026-10-26' }, totalResults: 1, results: [{ celex: '62024CJ0001', title: 't' }] },
      headers: { 'x-source': 'live' },
    }));
    expect(calls[0].method).toBe('GET');
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({ days: '3', documentType: 'judgment', limit: '20' });
    expect(data.window).toBe('2026-10-23..2026-10-26');
    expect(data.source).toBe('live');
  });
});

describe('lex_semantic_legislation', () => {
  const consolidatedHit = {
    id: 'u1', law_id: '02013R0575-20190627', law_title: 'CRR (consolidated)', article_ref: 'art_92', language: 'en',
    score: 0.81234, snippet: 'Own funds requirements …', exact_match_law_id: false,
    consolidated: true, consolidatedAsOf: '2019-06-27', baseCelex: '32013R0575',
    consolidatedNote: 'The act as amended, consolidated as of 2019-06-27; not the authentic text. Only the act as published in the Official Journal is authentic (32013R0575).',
    baseAct: { law_id: '32013R0575', article_ref: 'art_92', score: 0.8 },
    asOf: '2019-06-01', asOfResolved: true, asOfVersion: { celex: '02013R0575-20190627', date: '2019-06-27', kind: 'consolidated' },
    metadata: { opaque: true },
  };

  it('sends asOf and the other parameters; keeps consolidated + asOf labels; adds citing guidance', async () => {
    const { calls, data } = await call('lex_semantic_legislation', { query: 'own funds requirements', asOf: '2019-06-01', language: 'en', min_score: 0.5 }, () => ({
      body: {
        success: true, searchType: 'semantic-legislation', query: 'own funds requirements', resultCount: 1,
        results: [consolidatedHit], metadata: { x: 1 }, tookMs: 900, asOf: '2019-06-01',
        asOfSummary: { liveFetches: 1, unresolved: 0 }, subscription: { tier: 'STARTER', maxResults: 20 },
      },
    }));
    expect(calls[0].url.pathname).toBe('/api/v1/legislation/semantic');
    expect(calls[0].body).toEqual({ query: 'own funds requirements', asOf: '2019-06-01', limit: 10, min_score: 0.5, language: 'en' });
    const hit = data.results[0];
    expect(hit).toMatchObject({
      law_id: '02013R0575-20190627', article_ref: 'art_92', score: 0.812, consolidated: true, consolidatedAsOf: '2019-06-27',
      baseCelex: '32013R0575', baseAct: { law_id: '32013R0575', article_ref: 'art_92', score: 0.8 },
      asOfResolved: true, asOfVersion: { kind: 'consolidated' },
    });
    expect(hit.consolidatedNote).toMatch(/not the authentic text/);
    expect(hit).not.toHaveProperty('id');
    expect(hit).not.toHaveProperty('metadata');
    expect(data.asOf).toBe('2019-06-01');
    expect(data.asOfSummary).toEqual({ liveFetches: 1, unresolved: 0 });
    expect(data.citing).toMatch(/The authentic act is baseCelex/);
    expect(data).not.toHaveProperty('asOfCaveat');
  });

  it('S2: groups unresolved hits by reason class with per-class guidance', async () => {
    const hit = (law_id: string, asOfReason: string) => ({ law_id, article_ref: 'art_1', score: 0.7, asOf: '2019-06-01', asOfResolved: false, asOfReason });
    const { data } = await call('lex_semantic_legislation', { query: 'x', asOf: '2019-06-01' }, () => ({
      body: {
        success: true, asOf: '2019-06-01', asOfSummary: { liveFetches: 1, unresolved: 4 },
        results: [
          hit('32024R1689', 'not_yet_adopted'),
          hit('32013R0575', 'fetch_pending'),
          hit('32016R0679', 'insufficient_credits'),
          hit('32006R1907', 'article_not_in_version'),
          { law_id: '32019R0001', article_ref: 'art_2', score: 0.8, asOf: '2019-06-01', asOfResolved: true },
        ],
      },
    }));
    const c = data.asOfCaveat;
    expect(c.notInForce).toEqual(['32024R1689 art_1 (not_yet_adopted)']);
    expect(c.retryable).toEqual(['32013R0575 art_1 (fetch_pending)']);
    expect(c.needsCredits).toEqual(['32016R0679 art_1 (insufficient_credits)']);
    expect(c.unavailable).toEqual(['32006R1907 art_1 (article_not_in_version)']);
    expect(c.note).toBe('Unresolved hits carry the indexed text, not established as the text for 2019-06-01.');
    expect(c.guidance.join(' ')).toMatch(/not in force on 2019-06-01.*that is the answer/);
    expect(c.guidance.join(' ')).toMatch(/call again shortly/);
    expect(c.guidance.join(' ')).toMatch(/credit pool could not cover/);
    expect(data).not.toHaveProperty('citing');
  });

  it('S2: only the classes present are reported', async () => {
    const { data } = await call('lex_semantic_legislation', { query: 'x', asOf: '2001-01-01' }, () => ({
      body: { success: true, asOf: '2001-01-01', results: [{ law_id: '32016R0679', article_ref: 'art_17', asOf: '2001-01-01', asOfResolved: false, asOfReason: 'no_longer_in_force' }] },
    }));
    expect(Object.keys(data.asOfCaveat).sort()).toEqual(['guidance', 'notInForce', 'note']);
  });

  it('without consolidated hits the output has no citing note', async () => {
    const { data } = await call('lex_semantic_legislation', { query: 'right to be forgotten' }, () => ({
      body: { success: true, results: [{ law_id: '32016R0679', law_title: 'GDPR', article_ref: 'art_17', score: 0.73, snippet: 's' }] },
    }));
    expect(data).toEqual({ resultCount: 1, results: [{ law_id: '32016R0679', law_title: 'GDPR', article_ref: 'art_17', score: 0.73, snippet: 's' }] });
  });

  it('bounds full texts by maxChars', async () => {
    const { data } = await call('lex_semantic_legislation', { query: 'x', include: ['text'], maxChars: 4000 }, () => ({
      body: { success: true, results: [{ law_id: 'A', text: 'y'.repeat(5000) }, { law_id: 'B', text: 'z'.repeat(5000) }] },
    }));
    expect(data.results[0].text.length).toBeLessThan(2200);
    expect(data.note).toMatch(/truncated/);
  });
});

describe('lex_semantic_case_law', () => {
  it('one result per case: the judgment, with its opinion and summary named under it', async () => {
    const row = (celex: string, score: number) => ({ score, language: 'en', metadata: { celex_id: celex, document_type: 'x' } });
    const { calls, data } = await call('lex_semantic_case_law', { query: 'recording of working time', limit: 2, min_score: 0.6 }, () => ({
      body: { success: true, results: [row('62017CC0055', 0.9), row('62021CJ0396_SUM', 0.85), row('62017CJ0055', 0.8), row('62021CJ0396', 0.7), row('62020CJ0001', 0.65)] },
    }));
    expect(calls[0].body).toMatchObject({ limit: 6, min_score: 0.6 });
    expect(data.results.map((r: { celex: string }) => r.celex)).toEqual(['62017CJ0055', '62021CJ0396']);
    expect(data.results[0]).toMatchObject({ score: 0.8, sameCase: [{ celex: '62017CC0055', score: 0.9 }] });
    expect(data.resultCount).toBe(2);
    expect(data).not.toHaveProperty('note');
  });

  it('full texts are not asked for beyond limit; a query that cites an act is told about lex_cited_by', async () => {
    const ask = (args: Record<string, unknown>) => call('lex_semantic_case_law', args, () => ({ body: { success: true, results: [] } }));
    expect((await ask({ query: 'passenger rights', limit: 4, include: ['text'] })).calls[0].body).toMatchObject({ limit: 4 });
    expect((await ask({ query: 'Article 12(2) Directive 2015/2302 termination fee' })).data.note).toMatch(/lex_cited_by/);
    expect((await ask({ query: 'the rule of C-311/18 on transfers' })).data).not.toHaveProperty('note');
  });

  it('the ruling takes the place of the model-written summary', async () => {
    const hit = (ruling: unknown) => ({ body: { success: true, results: [{ score: 0.8, language: 'fr', summary: 'Infringement alone can suffice.', snippet: 'Infringement alone', ruling, metadata: { celex_id: '62021CJ0687' } }] } });
    const ask = async (ruling: unknown) => (await call('lex_semantic_case_law', { query: 'GDPR damages' }, () => hit(ruling))).data.results[0];
    const held = await ask({ text: 'On those grounds, the Court hereby rules: …', language: 'en', truncated: true });
    expect(held).toMatchObject({ ruling: 'On those grounds, the Court hereby rules: …', rulingLanguage: 'en', rulingNote: expect.stringMatching(/operativePart/) });
    for (const k of ['summary', 'summaryNote', 'snippet']) expect(held).not.toHaveProperty(k);
    expect(await ask({ text: 'Dit pour droit', language: 'fr' })).not.toHaveProperty('rulingLanguage');
    for (const none of [undefined, { text: ' ' }, 'x']) expect(await ask(none)).toMatchObject({ summary: 'Infringement alone can suffice.', summaryNote: expect.any(String) });
  });

  it('forwards hyde, language, include and typed filters; drops snapshot ids and duplicate snippet', async () => {
    const { calls, data } = await call('lex_semantic_case_law', {
      query: 'credit scoring article 22', hyde: true, language: 'fr', filters: { court: 'Court of Justice', date_from: '2020-01-01' },
    }, () => ({
      body: {
        success: true, resultCount: 1, hyde: true, hypotheticalDocument: 'long…',
        results: [{
          case_id: 'snap-1', score: 0.7642, case_name: 'SCHUFA', case_number: 'C-634/21', ecli: 'ECLI:EU:C:2023:957',
          court: 'Court of Justice', decision_date: '2023-12-07', language: 'en', summary: 'The Court held …', snippet: 'The Court held …',
          metadata: { celex_id: '62021CJ0634', document_type: 'judgment' }, outcome: 'upheld',
        }],
        metadata: { model: 'x' }, tookMs: 2000,
      },
    }));
    expect(calls[0].url.pathname).toBe('/api/v1/search/semantic');
    expect(calls[0].body).toEqual({
      query: 'credit scoring article 22', limit: 30, min_score: 0.5, language: 'fr', hyde: true,
      filters: { court: 'Court of Justice', date_from: '2020-01-01' },
    });
    expect(data.results[0]).toEqual({
      celex: '62021CJ0634', documentType: 'judgment', score: 0.764, case_name: 'SCHUFA', case_number: 'C-634/21',
      ecli: 'ECLI:EU:C:2023:957', court: 'Court of Justice', decision_date: '2023-12-07', summary: 'The Court held …', outcome: 'upheld',
      summaryNote: expect.stringMatching(/^Written by a model/),
    });
    expect(data.hyde).toBe(true);
    expect(data).not.toHaveProperty('hypotheticalDocument');
  });
});

describe('citation tools', () => {
  it('lex_cited_by: query params and grouped edges', async () => {
    const { calls, data } = await call('lex_cited_by', { celexNumber: '32008R1272', citationType: 'amendment' }, () => ({
      body: {
        success: true, targetDocument: '32008R1272', totalCitations: 2, uniqueDocuments: 1, limit: 50, offset: 0,
        citedBy: [{ celexNumber: '32009R0790', title: 'Commission Regulation (EC) No 790/2009', citationCount: 1, citations: [{ citationType: 'amendment', contextSnippet: null, extractedAt: '2026-01-01' }] }],
        relationSync: { source: 'cellar', status: 'fresh', syncedAt: '2026-10-20T00:00:00Z' },
      },
    }));
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({ citationType: 'amendment', limit: '50', offset: '0' });
    expect(data.citedBy[0]).toEqual({ celex: '32009R0790', title: 'Commission Regulation (EC) No 790/2009', types: ['amendment'], count: 1 });
    expect(data.relationSync.status).toBe('fresh');
  });

  it('lex_citation_network now forwards citationType / limit / offset', async () => {
    const { calls, data } = await call('lex_citation_network', { celexNumber: '32016R0679', limit: 10 }, () => ({
      body: {
        success: true, document: '32016R0679',
        network: { celexNumber: '32016R0679', citesCount: 1, citedByCount: 0, cites: [{ celexNumber: '31995L0046', title: 'Directive 95/46/EC', count: 2, types: ['repeal'] }], citedBy: [] },
        paging: { limit: 10, offset: 0, citesTotal: 1, citedByTotal: 0 },
      },
    }));
    expect(calls[0].url.searchParams.get('limit')).toBe('10');
    expect(data.cites[0]).toEqual({ celex: '31995L0046', title: 'Directive 95/46/EC', types: ['repeal'], count: 2 });
  });

  it('lex_citation_path / lex_related / lex_extract_citations shape compactly', async () => {
    const p = await call('lex_citation_path', { from: '62018cj0311', to: '32016R0679', maxDepth: 4 }, () => ({
      body: { success: true, from: '62018CJ0311', to: '32016R0679', found: true, pathLength: 1, maxDepth: 4, path: [{ celexNumber: '62018CJ0311', title: 'Schrems II', titleSource: 'corpus' }, { celexNumber: '32016R0679', title: 'GDPR' }] },
    }));
    expect(p.calls[0].url.pathname).toBe('/api/v1/citations/path/62018CJ0311/32016R0679');
    expect(p.data.path[0]).toEqual({ celex: '62018CJ0311', title: 'Schrems II' });

    const r = await call('lex_related', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, celexNumber: '32016R0679', method: 'bibliographic-coupling', count: 1, related: [{ celexNumber: '32016L0680', title: 'LED', sharedCount: 9, sharedTargets: Array(30).fill('X'), titleSource: 'corpus' }] },
    }));
    expect(r.data.related[0].sharedTargets).toHaveLength(10);

    const e = await call('lex_extract_citations', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, citationCount: 2, alreadyExtracted: false, citations: [{ targetCelex: '31995L0046', citationType: 'repeal', contextSnippet: null }] },
    }));
    expect(e.calls[0].body).toEqual({ celexNumber: '32016R0679' });
    expect(e.data.citations).toEqual([{ celex: '31995L0046', type: 'repeal' }]);
  });
});

describe('citation tools: includeNational + national ids', () => {
  it('lex_cited_by accepts a national id and forwards includeNational', async () => {
    const { calls, data } = await call('lex_cited_by', { celexNumber: 'at-nor-12345', includeNational: true }, () => ({
      body: {
        success: true, targetDocument: 'AT-NOR-12345', totalCitations: 0, limit: 50, offset: 0, citedBy: [],
        includeNational: true,
      },
    }));
    expect(calls[0].url.pathname).toBe('/api/v1/citations/cited-by/AT-NOR-12345');
    expect(calls[0].url.searchParams.get('includeNational')).toBe('true');
    expect(data.includeNational).toBe(true);
  });

  it('lex_cites, lex_citation_network, lex_related, lex_citation_stats all wire includeNational through and keep it in the output', async () => {
    const cites = await call('lex_cites', { celexNumber: '32016R0679', includeNational: true }, () => ({
      body: { success: true, sourceDocument: '32016R0679', cites: [], includeNational: true },
    }));
    expect(cites.calls[0].url.searchParams.get('includeNational')).toBe('true');
    expect(cites.data.includeNational).toBe(true);

    const network = await call('lex_citation_network', { celexNumber: '32016R0679', includeNational: false }, () => ({
      body: { success: true, document: '32016R0679', network: { cites: [], citedBy: [] }, paging: {}, includeNational: false },
    }));
    expect(network.calls[0].url.searchParams.get('includeNational')).toBe('false');
    expect(network.data.includeNational).toBe(false);

    const related = await call('lex_related', { celexNumber: '32016R0679', includeNational: true }, () => ({
      body: { success: true, celexNumber: '32016R0679', method: 'bibliographic-coupling', count: 0, related: [], includeNational: true },
    }));
    expect(related.calls[0].url.searchParams.get('includeNational')).toBe('true');
    expect(related.data.includeNational).toBe(true);

    const stats = await call('lex_citation_stats', { includeNational: true }, () => ({
      body: { success: true, stats: { totalCitations: 0, mostCited: [], mostCiting: [] }, includeNational: true },
    }));
    expect(stats.calls[0].url.searchParams.get('includeNational')).toBe('true');
    expect(stats.data.includeNational).toBe(true);
  });

  it('lex_citation_path accepts national ids on from/to and forwards includeNational', async () => {
    const { calls, data } = await call('lex_citation_path', { from: 'AT-NOR-1', to: '32016R0679', includeNational: true }, () => ({
      body: { success: true, from: 'AT-NOR-1', to: '32016R0679', found: false, maxDepth: 3, path: [], includeNational: true },
    }));
    expect(calls[0].url.pathname).toBe('/api/v1/citations/path/AT-NOR-1/32016R0679');
    expect(calls[0].url.searchParams.get('includeNational')).toBe('true');
    expect(data.includeNational).toBe(true);
  });

  it('is absent from the output when the response never carried it (EU-only accounts)', async () => {
    const { data } = await call('lex_cited_by', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, targetDocument: '32016R0679', citedBy: [] },
    }));
    expect(data).not.toHaveProperty('includeNational');
  });

  it('below BUSINESS: 403 with an upgrade pointer (includeNational requested)', async () => {
    const { result } = await call('lex_cites', { celexNumber: '32016R0679', includeNational: true }, () => ({
      status: 403,
      body: { error: 'National-law access requires a BUSINESS plan or higher', message: 'National documents in citation results are available on the BUSINESS, SCALE and ENTERPRISE plans.', upgradeUrl: '/pricing' },
    }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/plan or subscription does not allow/);
  });

  it('a national id whose jurisdiction is not live: 404, guided to the national tools (not lex_resolve/lex_search)', async () => {
    const { result } = await call('lex_cites', { celexNumber: 'es-nor-1' }, () => ({
      status: 404,
      body: { error: 'Document not found: ES-NOR-1' },
    }));
    expect(result.isError).toBe(true);
    const text = result.content[0].text as string;
    expect(text).toMatch(/lex_national_coverage/);
    expect(text).toMatch(/lex_list_national_documents/);
    expect(text).not.toMatch(/lex_resolve/);
    expect(text).not.toMatch(/lex_search\b/);
  });
});

describe('identity, versions, info, export', () => {
  it('lex_resolve posts the identifier', async () => {
    const { calls, data } = await call('lex_resolve', { identifier: 'ECLI:EU:C:2020:559' }, () => ({
      body: { success: true, identifier: 'ECLI:EU:C:2020:559', identifierType: 'ecli', resolvedVia: 'ecli-corpus', celex: '62018CJ0311', urls: {}, subscription: {} },
    }));
    expect(calls[0].body).toEqual({ identifier: 'ECLI:EU:C:2020:559' });
    expect(data.celex).toBe('62018CJ0311');
    expect(data).not.toHaveProperty('subscription');
  });

  it('a number that names no document: lex_resolve gives no links, lex_transposition says it is not found', async () => {
    const answer = (exists: unknown) => () => ({ body: { success: true, identifier: '32014R1987', identifierType: 'celex', resolvedVia: 'celex', verified: false, exists, celex: '32014R1987', urls: { html: 'https://eur-lex.europa.eu/x' } } });
    const none = (await call('lex_resolve', { identifier: '32014R1987' }, answer(false))).data;
    expect(none).toMatchObject({ celex: '32014R1987', exists: false, note: expect.stringMatching(/No document has the number 32014R1987/) });
    expect(none).not.toHaveProperty('urls');
    for (const exists of [true, null, undefined]) {
      const { data } = await call('lex_resolve', { identifier: '32014R1987' }, answer(exists));
      expect(data).toHaveProperty('urls');
      expect(data).not.toHaveProperty('note');
    }
    const measures = (exists: unknown) => () => ({ body: { success: true, document: { id: '32017L0746', celexNumber: '32017L0746', jurisdiction: 'EU', documentKind: 'act', title: null, exists }, jurisdictions: [], truncated: false } });
    expect((await call('lex_transposition', { celexNumber: '32017L0746' }, measures(false))).data).toMatchObject({ document: { exists: false }, notFound: expect.stringMatching(/No act has the number 32017L0746/) });
    expect((await call('lex_transposition', { celexNumber: '32017L0746' }, measures(true))).data).not.toHaveProperty('notFound');
  });

  it('lex_get_document_version: by date or version, exactly one', async () => {
    const reply = () => ({ body: { success: true, celex: '32016R0679', language: 'en', asOf: '2026-06-15', document: { version: 2, isCurrent: false, fetchedAt: '2026-03-15', parsedContent: fakeDocument(2).content } } });
    const byDate = await call('lex_get_document_version', { celexNumber: '32016R0679', date: '2026-06-15' }, reply);
    expect(byDate.calls[0].url.pathname).toBe('/api/v1/documents/32016R0679/at/2026-06-15');
    expect(byDate.data.content.articles).toHaveLength(2);
    expect(byDate.data.semantics).toBe('Observation snapshots (as fetched by LexAPI), not the law in force on a date.');
    // The date the snapshot was looked up for is not an in-force date.
    expect(byDate.data.snapshotDate).toBe('2026-06-15');
    expect(byDate.data).not.toHaveProperty('asOf');
    const byVersion = await call('lex_get_document_version', { celexNumber: '32016R0679', version: 2 }, reply);
    expect(byVersion.calls[0].url.pathname).toBe('/api/v1/documents/32016R0679/versions/2');
    const neither = await call('lex_get_document_version', { celexNumber: '32016R0679' }, reply);
    expect(neither.result.isError).toBe(true);
    expect(neither.calls).toHaveLength(0);
  });

  it('lex_document_versions shortens hashes', async () => {
    const { data } = await call('lex_document_versions', { celexNumber: '32016R0679' }, () => ({
      body: { success: true, celex: '32016R0679', currentVersion: 2, versions: [{ version: 2, isCurrent: true, contentHash: 'abcdef0123456789', fetchedAt: 'x' }, { version: 1, isCurrent: false, contentHash: '0123456789abcdef', fetchedAt: 'y' }] },
    }));
    expect(data.versions[0]).toEqual({ version: 2, isCurrent: true, fetchedAt: 'x', contentHash: 'abcdef012345' });
    expect(data.versions[1]).not.toHaveProperty('isCurrent');
  });

  it('lex_info: drops the endpoint map', async () => {
    const { data } = await call('lex_info', {}, () => ({
      body: { service: 'LexAPI', version: '2.0.0', endpoints: { huge: true }, subscription: { tier: 'FREE' }, credits: { operation_weight: 0, remaining: 480, limit: 500 }, supportedLanguages: ['en', 'fr'] },
    }));
    expect(data).toEqual({ service: 'LexAPI', apiVersion: '2.0.0', subscription: { tier: 'FREE' }, credits: { remaining: 480, limit: 500 }, supportedLanguages: 'en,fr' });
  });

  it('lex_export: small defaults, NDJSON parsed, content off', async () => {
    const { calls, data } = await call('lex_export', { documentType: ['Regulation'] }, () => ({
      raw: [
        JSON.stringify({ _meta: { totalMatching: 120 } }),
        JSON.stringify({ celex: '32016R0679', title: 'GDPR', documentType: 'Regulation', contentHash: 'h', lastSeenAt: '2026-10-01' }),
        JSON.stringify({ _done: { written: 1, truncated: true, skippedStubs: 0 } }),
      ].join('\n'),
      headers: { 'content-type': 'application/x-ndjson' },
    }));
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({ documentType: 'Regulation', includeContent: 'false', limit: '20' });
    // No settled charge on the trailer (a plan without credits): no billing line.
    expect(data).not.toHaveProperty('billing');
    expect(data).toEqual({ totalMatching: 120, returned: 1, truncated: true, skippedStubs: 0, rows: [{ celex: '32016R0679', title: 'GDPR', documentType: 'Regulation', lastSeenAt: '2026-10-01' }] });
  });
});

describe('webhook tools', () => {
  it('create: requires criteria or a watch list; never retried; warns about the one-time secret', async () => {
    const none = await call('lex_create_webhook', { name: 'x', url: 'https://example.com/h' }, () => ({ body: {} }));
    expect(none.result.isError).toBe(true);
    expect(none.calls).toHaveLength(0);

    const { calls, data } = await call('lex_create_webhook', { name: 'Chemicals', url: 'https://example.com/h', watchCelex: ['32006r1907'] }, () => ({
      status: 201,
      body: { success: true, message: 'Webhook created', webhook: { id: 'w1', secret: 'abc', status: 'ACTIVE' } },
    }));
    expect(calls[0].body).toEqual({ name: 'Chemicals', url: 'https://example.com/h', watchCelex: ['32006R1907'] });
    expect(data.webhook.secret).toBe('abc');
    expect(data.important).toMatch(/only in this response/);
  });

  it('criteria are strict (unknown keys are refused, as the API would)', () => {
    const s = z.object(byName.lex_create_webhook.inputSchema);
    expect(s.safeParse({ name: 'x', url: 'https://e.com', searchCriteria: { query: 'AI', bogus: 1 } }).success).toBe(false);
  });

  it('update takes the same typed criteria as create, and says what it replaces', () => {
    const s = z.object(byName.lex_update_webhook.inputSchema);
    expect(s.safeParse({ id: 'w1', searchCriteria: { query: 'AI', documentType: ['regulation'], year: 2026 } }).success).toBe(true);
    const bad = s.safeParse({ id: 'w1', searchCriteria: { query: 'AI', bogus: 1 } });
    expect(bad.success).toBe(false);
    // The message names the failing key, not just "Invalid input".
    expect(JSON.stringify(bad.error?.issues)).toMatch(/bogus/);
    const badDate = s.safeParse({ id: 'w1', searchCriteria: { dateFrom: '1 June' } });
    expect(badDate.error?.issues[0].path).toEqual(['searchCriteria', 'dateFrom']);
    expect(badDate.error?.issues[0].message).toMatch(/YYYY-MM-DD/);
    expect(s.safeParse({ id: 'w1', searchCriteria: null }).success).toBe(true);
    // Value forms the API accepts are accepted on create and update alike.
    const create = z.object(byName.lex_create_webhook.inputSchema);
    for (const criteria of [{ year: '2026' }, { year: ['2025', 2026] }, { domain: 'eu_law' }, { query: null, documentType: 'regulation' },
      { dateFrom: null, year: null, documentType: null }, { year: 1900 },
      { query: null, documentType: null, author: null, subdomain: null, dateFrom: null, dateTo: null, year: null, textScope: null, domain: null, language: null }]) {
      expect(s.safeParse({ id: 'w1', searchCriteria: criteria }).success, JSON.stringify(criteria)).toBe(true);
      expect(create.safeParse({ name: 'n', url: 'https://e.com', searchCriteria: criteria }).success, JSON.stringify(criteria)).toBe(true);
    }
    // A refused year says what is expected.
    expect(JSON.stringify(s.safeParse({ id: 'w1', searchCriteria: { year: 26 } }).error?.issues)).toMatch(/4-digit year/);
    expect((byName.lex_create_webhook.inputSchema.searchCriteria as any).unwrap().shape.domain.description).toMatch(/EU_LAW or ALL/);
    for (const criteria of [{ year: '26' }, { year: 12345 }, { domain: 'NATIONAL_LAW' }, { textScope: 'text' }]) {
      expect(s.safeParse({ id: 'w1', searchCriteria: criteria }).success, JSON.stringify(criteria)).toBe(false);
      expect(create.safeParse({ name: 'n', url: 'https://e.com', searchCriteria: criteria }).success, JSON.stringify(criteria)).toBe(false);
    }
    expect((byName.lex_update_webhook.inputSchema.watchCelex as any).description).toMatch(/Replaces the whole watch list/);
    expect((byName.lex_update_webhook.inputSchema.searchCriteria as any).description).toMatch(/Replaces the stored criteria as a whole/);
  });

  it('update forwards only the given fields, including searchCriteria: null', async () => {
    const { calls } = await call('lex_update_webhook', { id: 'w1', status: 'ACTIVE', searchCriteria: null }, () => ({ body: { success: true, webhook: {}, requeuedDeliveries: 0 } }));
    expect(calls[0].method).toBe('PUT');
    expect(calls[0].body).toEqual({ status: 'ACTIVE', searchCriteria: null });
  });

  it('get with delivery paging calls the deliveries endpoint', async () => {
    const { calls, data } = await call('lex_get_webhook', { id: 'w1', deliveriesLimit: 5 }, (c) => (c.url.pathname.endsWith('/deliveries')
      ? { body: { success: true, total: 7, deliveries: [{ id: 'd1', status: 'FAILED', payload: { event: 'documents.new', data: { count: 3, documents: [] } }, responseStatus: 500, attemptCount: 7 }] } }
      : { body: { success: true, webhook: { id: 'w1', name: 'n', recentDeliveries: [] } } }));
    expect(calls.map((c) => c.url.pathname)).toEqual(['/api/v1/webhooks/w1', '/api/v1/webhooks/w1/deliveries']);
    expect(data.deliveriesTotal).toBe(7);
    expect(data.deliveries[0]).toEqual({ id: 'd1', status: 'FAILED', event: 'documents.new', documents: 3, responseStatus: 500, attemptCount: 7 });
  });

  it('delete reports the id', async () => {
    const { calls, data } = await call('lex_delete_webhook', { id: 'w1' }, () => ({ status: 204 }));
    expect(calls[0].method).toBe('DELETE');
    expect(data).toEqual({ deleted: 'w1' });
  });
});

describe('review round 2', () => {
  it('F4: webhook URLs must be public https (mirrors the API egress guard)', () => {
    const create = z.object(byName.lex_create_webhook.inputSchema);
    const ok = (url: string) => create.safeParse({ name: 'n', url, watchCelex: ['32006R1907'] }).success;
    expect(ok('https://hooks.acme.io/lexapi')).toBe(true);
    expect(ok('https://hooks.acme.io:8443/x')).toBe(true);
    expect(ok('https://93.184.216.34/x')).toBe(true);
    for (const bad of [
      'http://hooks.acme.io/x', 'http://10.0.0.5/x', 'http://localhost:6379/', 'https://localhost/x',
      'https://10.0.0.5/x', 'https://127.0.0.1/', 'https://169.254.169.254/latest/meta-data', 'https://192.168.1.10/',
      'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[fd00::1]/', 'https://[64:ff9b::a00:1]/',
      'https://redis/', 'https://qdrant:443/', 'https://db.internal/x', 'https://printer.local/',
      'https://hooks.acme.io:6379/', 'https://user:pw@hooks.acme.io/', 'https://2130706433/', 'not a url',
    ]) expect(ok(bad), bad).toBe(false);
    const update = z.object(byName.lex_update_webhook.inputSchema);
    expect(update.safeParse({ id: 'w1', url: 'http://10.0.0.5/x' }).success).toBe(false);
    expect(update.safeParse({ id: 'w1', status: 'PAUSED' }).success).toBe(true);
  });

  it('F5 (API 2.3.0): lex_export sends dateFrom/dateTo, changedSince and documentTypeCode', async () => {
    const { calls } = await call('lex_export', {
      dateFrom: '2024-01-01', dateTo: '2024-12-31', changedSince: '2026-05-11', documentTypeCode: ['regulation'],
    }, () => ({ raw: '{"_meta":{}}\n{"_done":{"written":0}}', headers: { 'content-type': 'application/x-ndjson' } }));
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({
      dateFrom: '2024-01-01', dateTo: '2024-12-31', changedSince: '2026-05-11', documentTypeCode: 'regulation', includeContent: 'false', limit: '20',
    });
  });

  it('F5: timestamps need a timezone; dates must be YYYY-MM-DD', () => {
    const s = z.object(byName.lex_export.inputSchema);
    expect(s.safeParse({ changedSince: '2026-05-11T10:00:00Z' }).success).toBe(true);
    expect(s.safeParse({ fetchedSince: '2026-05-11T10:00:00+02:00' }).success).toBe(true);
    expect(s.safeParse({ changedSince: '2026-05-11T10:00:00' }).success).toBe(false);
    expect(s.safeParse({ dateFrom: '01/02/2024' }).success).toBe(false);
  });

  it('F5 (review): the timestamp/date schema accepts exactly what the API accepts', () => {
    const s = z.object(byName.lex_export.inputSchema);
    // What the API's timestamp check accepts and refuses.
    const accepted = [
      '2026-05-11', '2026-05-11T10:00Z', '2026-05-11T10:00:00Z', '2026-05-11T10:00:00.123456789Z',
      '2026-05-11T10:00:00+0200', '2026-05-11T10:00:00-02:00', '2026-05-11T23:59:59.5+23:59',
    ];
    const rejected = [
      '2026-05-11T10:00:00.1234567891Z', '2026-02-30', '2026-02-30T10:00:00Z', '2026-05-11T24:00:00Z',
      '2026-05-11T10:60:00Z', '2026-05-11T10:00:60Z', '2026-05-11T10:00:00', '2026-05-11T10:00:00+99:00',
      '2026-05-11T10:00:00+02:60', '2026-05-11 10:00:00Z', '2026-05-11T10Z', '2026-05-11T10:00:00.Z',
      '2026-05-11T10:00:00z', '2026-05-11T10:00:00+2',
    ];
    for (const v of accepted) expect({ v, ok: s.safeParse({ changedSince: v }).success }).toEqual({ v, ok: true });
    for (const v of rejected) expect({ v, ok: s.safeParse({ fetchedSince: v }).success }).toEqual({ v, ok: false });
    expect(s.safeParse({ dateTo: '2024-02-29' }).success).toBe(true);
    expect(s.safeParse({ dateTo: '2023-02-29' }).success).toBe(false); // the API 400s a non-date
  });

  it('lex_export surfaces truncatedBy from the trailer', async () => {
    const { data } = await call('lex_export', {}, () => ({
      raw: '{"_meta":{}}\n{"celex":"A"}\n{"_done":{"written":1,"truncated":true,"truncatedBy":"credits"}}',
      headers: { 'content-type': 'application/x-ndjson' },
    }));
    expect(data).toMatchObject({ truncated: true, truncatedBy: 'credits' });
  });
});

describe('descriptions (review N3, N9, webhook URLs, N10)', () => {
  it('N3: cited-by no longer claims completeness; points at relationSync', () => {
    const d = byName.lex_cited_by.description;
    expect(d).not.toMatch(/are complete/);
    expect(d).toMatch(/relationSync/);
    expect(d).toMatch(/refreshed on read/);
  });

  it('N9 (API 2.3.0): export billing is stated exactly; documentType is a case-insensitive exact label', async () => {
    const t = byName.lex_export;
    expect(t.description).toMatch(/1 credit per row returned, at least 1 per call/);
    // The reservation is explained where it bites: on the 402.
    const { result } = await call('lex_export', { limit: 200 }, () => ({
      status: 402,
      body: { success: false, error: { code: 'CREDITS_EXHAUSTED', message: 'Credit pool exhausted', details: { weight: 200, available: 40 } } },
    }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/admitted for 1 credit/);
    expect(result.content[0].text).toMatch(/before any row is returned; once the rows have been counted the 1-credit admission is kept/);
    // Only the credit-pool 402 gets the sentence.
    const other = await call('lex_export', { limit: 200 }, () => ({
      status: 402, body: { success: false, error: { code: 'PAYMENT_REQUIRED', message: 'x' } },
    }));
    expect(other.result.content[0].text).not.toMatch(/admitted for 1 credit/);
    expect(result.content[0].text).toMatch(/needs 200 credits.*40 are available/);
    expect((t.inputSchema.documentType as any).description).toMatch(/matched exactly but ignoring case/);
    expect(t.description).not.toMatch(/No document-date filter/);
    expect(z.object(t.inputSchema).safeParse({ dateFrom: '2024-01-01' }).success).toBe(true);
  });

  it('webhook URLs must be public https', () => {
    expect(byName.lex_create_webhook.description).toMatch(/must be a public https URL/);
    expect((byName.lex_update_webhook.inputSchema.url as any).description).toMatch(/public https URL/);
  });

  it('N10: languages are validated without repeating the 24-code enum', () => {
    const s = z.object(byName.lex_get_document.inputSchema);
    expect(s.safeParse({ celexNumber: '32016R0679', language: 'hu' }).success).toBe(true);
    expect(s.safeParse({ celexNumber: '32016R0679', language: 'xx' }).success).toBe(false);
    expect(s.safeParse({ celexNumber: '32016R0679', acceptLanguages: ['fr', 'zz'] }).success).toBe(false);
  });
});

describe('errors reach the model as actionable tool errors', () => {
  it('402 from a semantic call', async () => {
    const { result } = await call('lex_semantic_case_law', { query: 'abc def' }, () => ({
      status: 402,
      body: { success: false, error: { code: 'CREDITS_EXHAUSTED', message: 'Credit pool exhausted', details: { weight: 5, available: 1, resetsAt: '2026-11-01T00:00:00.000Z' } } },
    }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/needs 5 credits.*1 are available.*2026-11-01/);
  });
});

describe('whole-number parameters without an upper bound', () => {
  // [tool, parameter, lowest value accepted]
  const PARAMS: Array<[string, string, number]> = [
    ['lex_get_document', 'offset', 0], ['lex_get_document_by_url', 'offset', 0], ['lex_get_document_version', 'offset', 0],
    ['lex_get_document_version', 'version', 1], ['lex_list_national_documents', 'page', 1], ['lex_get_national_document', 'offset', 0],
    ['lex_act_history', 'offset', 0], ['lex_cited_by', 'offset', 0], ['lex_cites', 'offset', 0], ['lex_citation_network', 'offset', 0],
    ['lex_transposition', 'offset', 0], ['lex_counterparts', 'offset', 0], ['lex_get_webhook', 'deliveriesOffset', 0],
  ];

  it('are published as integers with a minimum and no maximum', () => {
    const listed = JSON.stringify(tools.map((t) => z.toJSONSchema(z.object(t.inputSchema), { io: 'input' })));
    expect(listed).not.toContain(String(Number.MAX_SAFE_INTEGER));
    for (const [tool, param, min] of PARAMS) {
      const schema = z.toJSONSchema(z.object(byName[tool].inputSchema), { io: 'input' }) as { properties: Record<string, Record<string, unknown>> };
      expect(schema.properties[param], `${tool}.${param}`).toMatchObject({ type: 'integer', minimum: min });
      expect(schema.properties[param], `${tool}.${param}`).not.toHaveProperty('maximum');
    }
  });

  it('still accept only whole numbers from the minimum up', () => {
    for (const [tool, param, min] of PARAMS) {
      const s = byName[tool].inputSchema[param] as z.ZodType;
      for (const ok of [min, min + 1, 250_000, Number.MAX_SAFE_INTEGER]) expect(s.safeParse(ok).success, `${tool}.${param} ${ok}`).toBe(true);
      for (const bad of [min - 1, -1, 1.5, min + 0.5, 2 ** 53, 1e300, Infinity, -Infinity, NaN, '3', null, true]) {
        expect(s.safeParse(bad).success, `${tool}.${param} ${String(bad)}`).toBe(false);
      }
      for (const bad of [1.5, 2 ** 53]) {
        expect(s.safeParse(bad).error?.issues[0].message, `${tool}.${param} ${bad}`).toBe('must be a whole number within the safe integer range');
      }
    }
  });
});
