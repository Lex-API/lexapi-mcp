// The three workflow tools, against a stubbed API: both API shapes (with and
// without the in-force fields), and every way one of their calls can fail.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createLexServer, runTool } from '../src/server.js';
import { selectTools, tools, type ToolDef } from '../src/tools.js';
import { clientWith, parseText, type Call } from './helpers.js';

const byName = Object.fromEntries(tools.map((t) => [t.name, t])) as Record<string, ToolDef>;

type Reply = ReturnType<Parameters<typeof clientWith>[0]>;

async function call(name: string, args: Record<string, unknown>, reply: (c: Call, n: number) => Reply) {
  const tool = byName[name];
  const parsed = z.object(tool.inputSchema).parse(args);
  const { client, calls } = clientWith(reply, { maxRetries: 0 });
  const result = await runTool(tool, parsed, client);
  const text = result.content[0].text;
  return { result, calls, text, data: result.isError ? undefined : parseText(result), paths: calls.map((c) => c.url.pathname.replace('/api/v1', '')) };
}

const GDPR_URLS = { html: 'https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679' };
const metadata = (extra: Record<string, unknown> = {}) => ({
  success: true,
  metadata: {
    celexNumber: '32016R0679', celex: '32016R0679',
    title: 'Regulation (EU) 2016/679 (General Data Protection Regulation)',
    documentType: 'Regulation', documentTypeCode: 'regulation',
    dateOfDocumentISO: '2016-04-27', dateOfEffectISO: '2016-05-24',
    eli: 'http://data.europa.eu/eli/reg/2016/679/oj', urls: GDPR_URLS,
    ...extra,
  },
});
const articleDoc = (articles: unknown[], extra: Record<string, unknown> = {}) => ({
  success: true,
  document: {
    celex: '32016R0679', title: 'Regulation (EU) 2016/679', documentType: 'Regulation', dateOfDocumentISO: '2016-04-27',
    language: 'en', urls: GDPR_URLS, textAvailability: { available: true }, content: { articles }, ...extra,
  },
});
const notFound = (message: string) => ({ status: 404, body: { success: false, error: { code: 'NOT_FOUND', message } } });
const exhausted = (weight = 5) => ({
  status: 402,
  body: { success: false, error: { code: 'CREDITS_EXHAUSTED', message: 'Credit pool exhausted', details: { weight, available: 0, resetsAt: '2026-12-01T00:00:00.000Z' } } },
});
const rateLimited = () => ({ status: 429, headers: { 'retry-after': '30' }, body: { error: 'Rate limit exceeded', code: 'RATE_LIMITED', retryAfter: 30 } });
const tierForbidden = () => ({ status: 403, body: { success: false, code: 'TIER_FORBIDDEN', error: 'National-law access is not included in your plan', jurisdiction: 'AT' } });
// A failed subscription payment: the API refuses every request (the test client's base is api.example.test).
const pastDue = () => ({
  status: 403,
  body: {
    success: false, code: 'PAYMENT_PAST_DUE', error: 'Payment past due',
    message: 'Your subscription payment failed, so API requests are refused. Pay the open invoice or update your card at javascript:alert(1); see the pricing page to upgrade your plan.',
    accessEndedAt: '2026-11-25T09:14:03.000Z', billingUrl: 'https://api.example.test/dashboard#billing',
  },
});
const PAST_DUE_TEXT = 'LexAPI error 403 (PAYMENT_PAST_DUE): Payment past due. A subscription payment for this account failed, so LexAPI refuses every API request from it until the payment succeeds (access ended at 2026-11-25T09:14:03.000Z); no LexAPI content was returned. Access returns when the open invoice is paid: the account holder pays it, or updates the card, in the LexAPI dashboard (https://api.example.test/dashboard#billing). Not retryable until then, with this or any other LexAPI tool; no credits were charged for this call.';
const NOT_PAST_DUE_WORDS = /plan|pricing|upgrade|javascript/i;
const allowanceExhausted = () => ({
  status: 402,
  headers: { 'x-national-limit': '30', 'x-national-remaining': '0' },
  body: { success: false, error: { code: 'NATIONAL_ALLOWANCE_EXHAUSTED', message: 'Monthly national allowance used', details: { jurisdiction: 'AT', limit: 30, remaining: 0, resetsAt: '2026-12-01T00:00:00.000Z' } } },
});

afterEach(() => { vi.restoreAllMocks(); });

describe('catalogue', () => {
  it('the workflow tools are read-only and listed in read-only mode', () => {
    const ro = selectTools({ readOnly: true }).map((t) => t.name);
    for (const name of ['lex_check_citation', 'lex_act_history', 'lex_research']) {
      expect(ro).toContain(name);
      expect(byName[name].write).toBeUndefined();
      expect(byName[name].annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    }
  });

  it('the texts say what the tools compute themselves, and describe rather than promote', () => {
    const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
    expect(readme).toMatch(/Two values are computed by the tools from what the API returned: `onDate.status`.*`celexYear`/);
    expect(readme).not.toMatch(/add no data of their own/);
    expect(byName.lex_act_history.description).not.toMatch(/webhook/i);
    expect(byName.lex_check_citation.description).not.toMatch(/Every value comes from an API answer/);
    expect(byName.lex_verify_citation).toBeUndefined();
  });

  it('inputs are checked before any call: dates, CELEX numbers, codes and bounds', () => {
    const parse = (name: string, args: Record<string, unknown>) => z.object(byName[name].inputSchema).parse(args);
    expect(() => parse('lex_check_citation', { identifier: '32016R0679', date: '2024-02-30' })).toThrow(/YYYY-MM-DD/);
    expect(() => parse('lex_check_citation', { identifier: 'x' })).toThrow();
    expect(() => parse('lex_act_history', { celexNumber: '!!' })).toThrow(/must look like 32016R0679/);
    expect(() => parse('lex_act_history', { celexNumber: '32016R0679', dates: 11 })).toThrow();
    expect(() => parse('lex_act_history', { celexNumber: '32016R0679', since: '2024' })).toThrow(/YYYY-MM-DD/);
    expect(() => parse('lex_research', { query: 'data protection', jurisdictions: ['austria'] })).toThrow(/two-letter codes/);
    expect(() => parse('lex_research', { query: 'data protection', jurisdictions: ['eu', 'at', 'de', 'nl', 'es', 'cz', 'si', 'pl', 'it'] })).toThrow();
    expect(() => parse('lex_research', { query: 'data protection', kinds: ['caselaw'] })).toThrow();
    expect(() => parse('lex_research', { query: 'data protection', limit: 21 })).toThrow();
    expect(parse('lex_research', { query: 'data protection', jurisdictions: 'EU, At' }).jurisdictions).toEqual(['eu', 'at']);
    expect(parse('lex_act_history', { celexNumber: '32016R0679' })).toMatchObject({ dates: 0, limit: 100, offset: 0 });
  });

  it('over MCP: listed with schemas, called, and bad arguments refused before any request', async () => {
    const { client, calls } = clientWith(() => ({ body: metadata({ inForce: true }), headers: { 'x-source': 'corpus' } }));
    const server = createLexServer(client, { readOnly: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: 'test', version: '1.0.0' });
    await mcp.connect(b);
    const { tools: listed } = await mcp.listTools();
    for (const name of ['lex_check_citation', 'lex_act_history', 'lex_research']) {
      const t = listed.find((x) => x.name === name)!;
      expect(t.annotations, name).toMatchObject({ readOnlyHint: true, openWorldHint: true });
      for (const [key, prop] of Object.entries(t.inputSchema.properties ?? {})) {
        expect((prop as { description?: string }).description, `${name}.${key}`).toBeTruthy();
      }
    }
    const bad = await mcp.callTool({ name: 'lex_check_citation', arguments: { identifier: '32016R0679', date: 'yesterday' } });
    expect(bad.isError).toBe(true);
    expect(calls).toHaveLength(0);
    const ok = await mcp.callTool({ name: 'lex_check_citation', arguments: { identifier: '32016R0679' } });
    expect(parseText(ok as any)).toMatchObject({ celex: '32016R0679', exists: true, inForce: true });
    expect(calls).toHaveLength(1);
    await mcp.close();
  });
});

describe('the in-force label on the other tools (API 2.19.0)', () => {
  const label = { inForce: false, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' };

  it('is passed through by metadata and document reads, and absent when the API sends none', async () => {
    const md = await call('lex_get_metadata', { celexNumber: '31995L0046' }, () => ({ body: metadata({ celex: '31995L0046', ...label }) }));
    expect(md.data).toMatchObject(label);
    const doc = await call('lex_get_document', { celexNumber: '32016R0679', articleId: '17' }, () => ({ body: articleDoc([{ id: 'art_17', number: 'Article 17', content: 'x' }], { inForce: true }) }));
    expect(doc.data.inForce).toBe(true);
    const plain = await call('lex_get_metadata', { celexNumber: '32016R0679' }, () => ({ body: metadata() }));
    for (const k of ['inForce', 'notInForceReason', 'endOfValidity', 'entryIntoForce']) expect(k in plain.data, k).toBe(false);
  });

  it('passes on which act repeals it and the correction notices (API 4.1.0)', async () => {
    const notes = { repeal: { repealedBy: ['32024L2853'], scope: 'whole', lastDay: '2026-12-08' }, corrigenda: [{ celex: '31985L0374R(01)', date: '1988-11-12' }] };
    const body = metadata({ celex: '31985L0374', celexNumber: '31985L0374', inForce: true, ...notes });
    expect((await call('lex_get_metadata', { celexNumber: '31985L0374' }, () => ({ body }))).data).toMatchObject({ inForce: true, ...notes });
    expect((await call('lex_check_citation', { identifier: '31985L0374' }, () => ({ body }))).data).toMatchObject({ inForce: true, ...notes });
    const hits = await call('lex_semantic_legislation', { query: 'defective products' }, () => ({
      body: { success: true, results: [{ law_id: '31985L0374', article_ref: 'art_1', score: 0.9, inForce: true, repeal: notes.repeal }] },
    }));
    expect(hits.data.results[0].repeal).toEqual(notes.repeal);
  });

  it('is passed through on semantic legislation hits', async () => {
    const { data } = await call('lex_semantic_legislation', { query: 'data protection' }, () => ({
      body: { success: true, results: [{ law_id: '31995L0046', article_ref: 'art_1', score: 0.9, ...label }, { law_id: '32016R0679', article_ref: 'art_1', score: 0.8 }] },
    }));
    expect(data.results[0]).toMatchObject(label);
    expect('inForce' in data.results[1]).toBe(false);
  });
});

describe('lex_check_citation', () => {
  it('a CELEX on an API without the in-force fields: exists, in force unknown', async () => {
    const { data, paths, calls } = await call('lex_check_citation', { identifier: 'celex:32016r0679' }, () => ({ body: metadata(), headers: { 'x-source': 'corpus' } }));
    expect(paths).toEqual(['/documents/metadata']); // a CELEX is not resolved
    expect(calls[0].body).toEqual({ celexNumber: '32016R0679' });
    expect(data).toMatchObject({
      identifierType: 'celex', celex: '32016R0679', exists: true,
      title: 'Regulation (EU) 2016/679 (General Data Protection Regulation)',
      url: GDPR_URLS.html, inForce: 'unknown', latestConsolidated: 'not_reported',
    });
    expect(data.inForceNote).toMatch(/No in-force status was returned/);
    expect(data.basis).toEqual({ celex: 'the CELEX as given', exists: 'lex_get_metadata: document returned (source: corpus)' });
    expect(data.notChecked).toBeUndefined();
  });

  it('API 2.19.0: the in-force label is passed on as it is', async () => {
    const inForce = await call('lex_check_citation', { identifier: '32016R0679' }, () => ({ body: metadata({ inForce: true }) }));
    expect(inForce.data.inForce).toBe(true);
    expect(inForce.data.inForceNote).toBeUndefined();
    expect(inForce.data.basis.inForce).toMatch(/status today.*amendments are not covered/);

    const repealed = await call('lex_check_citation', { identifier: '31995L0046', date: '2020-01-01' }, () => ({
      body: metadata({ celex: '31995L0046', celexNumber: '31995L0046', dateOfDocumentISO: '1995-10-24', inForce: false, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' }),
    }));
    expect(repealed.data).toMatchObject({ exists: true, inForce: false, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' });
    expect(repealed.data.onDate).toEqual({ date: '2020-01-01', status: 'after_end_of_validity', endOfValidity: '2018-05-24' });

    const notYet = await call('lex_check_citation', { identifier: '32024R1689', date: '2024-07-01' }, () => ({
      body: metadata({ celex: '32024R1689', dateOfDocumentISO: '2024-06-13', inForce: false, notInForceReason: 'not_yet_in_force', entryIntoForce: '2024-08-01' }),
    }));
    expect(notYet.data.onDate).toEqual({ date: '2024-07-01', status: 'before_entry_into_force', entryIntoForce: '2024-08-01' });
  });

  it('in-force fields that contradict each other are unknown, with a note', async () => {
    for (const fields of [{ inForce: true, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' }, { inForce: false }, { inForce: false, endOfValidity: '2018-05-24' }]) {
      const { data } = await call('lex_check_citation', { identifier: '32016R0679' }, () => ({ body: metadata(fields) }));
      expect(data.inForce).toBe('unknown');
      expect(data.inForceNote).toMatch(/contradict each other/);
      expect(data.notInForceReason).toBeUndefined();
      expect(data.basis.inForce).toBeUndefined();
      const history = await call('lex_act_history', { celexNumber: '32016R0679' }, (c) => (
        c.url.pathname.includes('/cited-by/') ? { body: { success: true, citedBy: [] } } : { body: metadata(fields) }
      ));
      expect(history.data.inForce).toBe('unknown');
      expect(history.data.inForceNote).toMatch(/contradict each other/);
      const search = await call('lex_research', { query: 'data protection', kinds: ['legislation'] }, () => ({ body: { success: true, results: [{ law_id: '32016R0679', article_ref: 'art_1', score: 0.9, ...fields }] } }));
      expect(search.data.results[0].inForce).toBe('unknown');
      for (const k of ['notInForceReason', 'endOfValidity', 'entryIntoForce']) expect(k in search.data.results[0], k).toBe(false);
      expect(search.data.results[0].inForceNote).toMatch(/contradict each other/);
    }
  });

  it('a date the returned dates do not settle is unknown, and one before the document date says so', async () => {
    const open = await call('lex_check_citation', { identifier: '32016R0679', date: '2019-01-01' }, () => ({ body: metadata({ inForce: true }) }));
    expect(open.data.onDate).toMatchObject({ date: '2019-01-01', status: 'unknown' });
    const early = await call('lex_check_citation', { identifier: '32016R0679', date: '2010-01-01' }, () => ({ body: metadata() }));
    expect(early.data.onDate).toEqual({ date: '2010-01-01', status: 'before_document_date', documentDate: '2016-04-27' });
  });

  it('a mistyped CELEX: the 404 is the answer, nothing else is claimed', async () => {
    const { data, result, paths } = await call('lex_check_citation', { identifier: '32016R0697' }, () => notFound('Document 32016R0697 does not exist on EUR-Lex'));
    expect(result.isError).toBeFalsy();
    expect(paths).toEqual(['/documents/metadata']);
    expect(data).toMatchObject({ celex: '32016R0697', exists: false, inForce: 'unknown' });
    expect(data.basis.exists).toBe('lex_get_metadata: LexAPI error 404 (NOT_FOUND): Document 32016R0697 does not exist on EUR-Lex');
    expect(data.title).toBeUndefined();
    expect(data.url).toBeUndefined();
  });

  it('an ELI is resolved first, then read', async () => {
    const { data, paths, calls } = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' }, (c) => (
      c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifier: 'x', identifierType: 'eli', resolvedVia: 'eli-cellar', verified: true, celex: '32016R0679', urls: GDPR_URLS } }
        : { body: metadata({ inForce: true }) }
    ));
    expect(paths).toEqual(['/resolve', '/documents/metadata']);
    expect(calls[0].body).toEqual({ identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' });
    expect(data).toMatchObject({ identifierType: 'eli', celex: '32016R0679', exists: true, inForce: true });
    expect(data.basis.celex).toBe('lex_resolve (eli-cellar; confirmed by a register)');
  });

  it('a URL is read off, not looked up: existence comes from the read alone', async () => {
    const { data } = await call('lex_check_citation', { identifier: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0697' }, (c) => (
      c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'url', resolvedVia: 'url', verified: false, celex: '32016R0697', urls: {} } }
        : notFound('Document 32016R0697 does not exist on EUR-Lex')
    ));
    expect(data).toMatchObject({ identifierType: 'url', celex: '32016R0697', exists: false });
    expect(data.basis.celex).toBe('lex_resolve (url; read off the identifier, not looked up)');
  });

  it('an ECLI LexAPI cannot resolve is unknown, not "does not exist"', async () => {
    const { data, paths } = await call('lex_check_citation', { identifier: 'ECLI:EU:C:2099:1' }, () => notFound('Could not resolve identifier to a CELEX: ECLI:EU:C:2099:1'));
    expect(paths).toEqual(['/resolve']);
    expect(data).toMatchObject({ identifierType: 'ecli', exists: 'unknown', inForce: 'unknown' });
    expect(data.notChecked[0]).toMatchObject({ call: 'lex_resolve', reason: 'not_found' });
    expect(data.notChecked[0].note).toMatch(/only for case law it holds.*not proof/);
    expect(data.celex).toBeUndefined();
  });

  const ARTICLES = [
    { id: 'art_6', number: 'Article 6', title: 'Lawfulness of processing', content: 'x' },
    { id: 'art_6a', number: 'Article 6a', title: 'Inserted', content: 'x' },
    { id: 'art_17', number: 'Article 17', title: 'Right to erasure', content: `1. The data subject shall have the right… ${'x'.repeat(600)}` },
  ];

  // The API returns only the article asked for; without articleId, all of them.
  const articleReply = (list: Array<Record<string, unknown>> = ARTICLES, extra: Record<string, unknown> = {}) => (c: Call): Reply => {
    const want = (c.body as { articleId?: string }).articleId;
    return { body: articleDoc(want === undefined ? list : list.filter((x) => x.id === `art_${want}`), extra), headers: { 'x-source': 'corpus' } };
  };

  it('an article that exists is read with the document in one call', async () => {
    const { data, paths, calls } = await call('lex_check_citation', { identifier: '32016R0679', article: 'Article 17' }, articleReply(ARTICLES, { inForce: true }));
    // One article is read, not the whole act.
    expect(paths).toEqual(['/documentContent']);
    expect(calls[0].body).toEqual({ celexNumber: '32016R0679', articleId: '17', include: ['metadata', 'articles'] });
    expect(data).toMatchObject({ exists: true, inForce: true });
    expect(data.article).toEqual({
      requested: 'Article 17', found: true, id: 'art_17', number: 'Article 17', title: 'Right to erasure', checkedIn: '32016R0679',
      excerpt: expect.any(String),
    });
    expect(data.article.excerpt.length).toBeLessThanOrEqual(300);
    expect(data.basis.article).toBe('lex_get_document with articleId');
  });

  it('common citation forms are mapped to the article number; a paragraph or point is reported as not checked', async () => {
    const reply = articleReply();
    for (const form of ['Art. 17', 'Art 17', 'art_17', 'ARTICLE 17', 'Article 17(1)', '17(1)(a)', 'Art. 17, para 2']) {
      const { data } = await call('lex_check_citation', { identifier: '32016R0679', article: form }, reply);
      expect(data.article, form).toMatchObject({ requested: form, found: true, id: 'art_17' });
      if (/[(,]/.test(form)) expect(data.article.notChecked, form).toMatch(/only the article was looked up/);
      else expect(data.article.notChecked, form).toBeUndefined();
    }
    const zeros = await call('lex_check_citation', { identifier: '32016R0679', article: 'Art. 017' }, reply);
    expect(zeros.data.article).toMatchObject({ found: true, id: 'art_17' });
    const suffix = await call('lex_check_citation', { identifier: '32016R0679', article: 'Article 6a' }, reply);
    expect(suffix.data.article).toMatchObject({ found: true, id: 'art_6a' });
  });

  it('a form that cannot be mapped is unknown, never "not found", and no document is read for it', async () => {
    for (const form of ['Annex I', '6 bis', 'recital 4', 'seventeen', '17th', 'Article 1st', '17 and 18', '17-19']) {
      const { data, paths } = await call('lex_check_citation', { identifier: '32016R0679', article: form }, () => ({ body: metadata() }));
      expect(paths, form).toEqual(['/documents/metadata']);
      expect(data.exists).toBe(true);
      expect(data.article, form).toMatchObject({ requested: form, found: 'unknown' });
      expect(data.article.note).toMatch(/could not be mapped to one article number/);
    }
  });

  it('an article that does not exist: found false, scoped to the article units that were compared', async () => {
    const { data, calls } = await call('lex_check_citation', { identifier: '32016R0679', article: 'Article 120' }, articleReply());
    // The article list is read only now, to tell a miss from a text without articles.
    expect(calls.map((c) => c.body)).toEqual([
      { celexNumber: '32016R0679', articleId: '120', include: ['metadata', 'articles'] },
      { celexNumber: '32016R0679', include: ['articles'] },
    ]);
    expect(data.basis.article).toBe('lex_get_document with articleId, then the article list of the text');
    expect(data.exists).toBe(true);
    expect(data.article).toEqual({
      requested: 'Article 120', found: false, checkedIn: '32016R0679',
      note: 'Article 120 is not among the 3 article units of 32016R0679 (written like "Article 6"); only the act as published was compared, and an article inserted by a later amendment is only in a consolidated version.',
    });
    expect(data.inForce).toBe('unknown');
    const cons = await call('lex_check_citation', { identifier: '02016R0679-20160504', article: '120' }, articleReply(ARTICLES, { celex: '02016R0679-20160504' }));
    expect(cons.data.article.note).toBe('Article 120 is not among the 3 article units of 02016R0679-20160504 (written like "Article 6"); only this consolidated version was compared.');
  });

  it('a text without article units (a judgment): the article is unknown, not "not found"', async () => {
    for (const content of [{ articles: [] }, {}, { paragraphs: [{ number: 1, text: 'x' }] }]) {
      const { data, calls } = await call('lex_check_citation', { identifier: '62018CJ0311', article: '17' }, () => ({
        body: articleDoc([], { celex: '62018CJ0311', content }),
      }));
      expect(data.exists).toBe(true);
      expect(data.article).toMatchObject({ requested: '17', found: 'unknown' });
      expect(data.article.note).toMatch(/has no article units as LexAPI holds it/);
      // The second read is skipped only when the answer has no articles key at all.
      expect(calls).toHaveLength('articles' in content ? 2 : 1);
      expect(data.basis.article).toBe('articles' in content ? 'lex_get_document with articleId, then the article list of the text' : 'lex_get_document with articleId');
    }
  });

  it('a unit whose id and number disagree is not reported as the article', async () => {
    const { data, calls } = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, () => ({
      body: articleDoc([{ id: 'art_17', number: 'Article 18', title: 'Another article', content: 'x' }]),
    }));
    expect(calls).toHaveLength(1);
    expect(data.article).toEqual({ requested: '17', found: 'unknown', note: 'A unit of 32016R0679 carries the id "art_17" and the number "Article 18", which disagree, so it is not reported as Article 17.' });
    expect(data.basis.article).toBe('lex_get_document with articleId');
    // The number decides when the id is in another form or absent.
    const numbered = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, () => ({ body: articleDoc([{ number: 'Article 17', content: 'x' }]) }));
    expect(numbered.data.article).toMatchObject({ found: true, number: 'Article 17' });
    const otherId = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, () => ({ body: articleDoc([{ id: 'd1e1888-1-1', number: 'Article 17', content: 'x' }]) }));
    expect(otherId.data.article).toMatchObject({ found: true, number: 'Article 17' });
  });

  it('the article list could not be read after a miss: the article is unknown, and the failed read is named', async () => {
    for (const [second, reason] of [[exhausted(), 'credits_exhausted'], [{ body: { success: true } }, 'unreadable_response'], [{ body: articleDoc(ARTICLES, { celex: '32016R0680' }) }, 'different_document']] as Array<[Reply, string]>) {
      const { data, calls } = await call('lex_check_citation', { identifier: '32016R0679', article: '120' }, (c, n) => (n === 1 ? articleReply()(c) : second));
      expect(calls).toHaveLength(2);
      expect(data).toMatchObject({ exists: true, title: 'Regulation (EU) 2016/679' });
      expect(data.article).toMatchObject({ requested: '120', found: 'unknown' });
      expect(data.article.note).toMatch(/could not be read/);
      expect(data.notChecked[0]).toMatchObject({ what: 'article', call: 'lex_get_document', reason });
      expect(data.basis.article).toBe('lex_get_document with articleId, then a read of the article list that failed');
    }
  });

  it('an article the API did not match by id but the list carries is found', async () => {
    const list = [{ id: 'art_1', number: 'Article 1', content: 'x' }, { id: '5a', number: 'Article 5a', content: 'y' }];
    const { data, calls } = await call('lex_check_citation', { identifier: '32016R0679', article: '5a' }, (c) => ({
      body: articleDoc((c.body as { articleId?: string }).articleId ? [] : list),
    }));
    expect(calls).toHaveLength(2);
    expect(data.article).toMatchObject({ found: true, number: 'Article 5a' });
  });

  it('a 200 that carries no document is not evidence that it exists', async () => {
    const replies: Reply[] = [
      { raw: '' },
      { raw: '<html><body>OK</body></html>', headers: { 'content-type': 'text/html' } },
      { body: { success: true } },
      { body: { success: true, metadata: { title: 'A title without an identifier' } } },
      { body: { success: false, metadata: { celex: '32016R0679', title: 'GDPR' } } },
      { body: [] },
    ];
    for (const reply of replies) {
      const { data, result } = await call('lex_check_citation', { identifier: '32016R0679' }, () => reply);
      expect(result.isError).toBeFalsy();
      expect(data).toMatchObject({ celex: '32016R0679', exists: 'unknown', inForce: 'unknown' });
      expect(data.title).toBeUndefined();
      expect(data.notChecked).toEqual([{
        what: 'existence, title, in-force status', call: 'lex_get_metadata', reason: 'unreadable_response',
        note: 'The answer carried no document with an identifier, so it does not show whether 32016R0679 exists.',
      }]);
    }
    const doc = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, () => ({ body: { success: true } }));
    expect(doc.data).toMatchObject({ exists: 'unknown' });
    expect(doc.data.article).toBeUndefined();
    const national = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => ({ body: { success: true, document: { title: 'Datenschutzgesetz' } } }));
    expect(national.data).toMatchObject({ id: 'AT-NOR-1', exists: 'unknown' });
    expect(national.data.notChecked[0].reason).toBe('unreadable_response');
    expect(national.data.title).toBeUndefined();
  });

  it('an answer about a different document is not reported as the one asked for', async () => {
    const other = () => ({ body: metadata({ celex: '32016R0680', celexNumber: '32016R0680', title: 'Directive (EU) 2016/680', inForce: true }) });
    const { data } = await call('lex_check_citation', { identifier: '32016R0679' }, other);
    expect(data).toMatchObject({ celex: '32016R0679', exists: 'unknown', inForce: 'unknown' });
    expect(data.title).toBeUndefined();
    expect(data.notChecked[0]).toMatchObject({
      reason: 'different_document',
      note: '32016R0679 was asked for and the answer is about 32016R0680; nothing from it is reported.',
    });
    // A consolidated version is not its base act, and the other way round.
    const base = await call('lex_check_citation', { identifier: '02016R0679-20160504' }, () => ({ body: metadata() }));
    expect(base.data).toMatchObject({ exists: 'unknown' });
    expect(base.data.notChecked[0].note).toMatch(/02016R0679-20160504 was asked for and the answer is about 32016R0679/);
    const resolved = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' }, (c) => (
      c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'eli', resolvedVia: 'eli-cellar', verified: true, celex: '32016R0679', urls: {} } }
        : other()
    ));
    expect(resolved.data).toMatchObject({ celex: '32016R0679', exists: 'unknown' });
    expect(resolved.data.notChecked[0].reason).toBe('different_document');
    const national = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => ({ body: { success: true, document: { id: 'AT-NOR-2', jurisdiction: 'AT', title: 'Another act' } } }));
    expect(national.data).toMatchObject({ id: 'AT-NOR-1', exists: 'unknown' });
    expect(national.data.notChecked[0].note).toMatch(/AT-NOR-1 was asked for and the answer is about AT-NOR-2/);
    expect(national.data.title).toBeUndefined();
  });

  it('a resolve answer without a CELEX is unknown', async () => {
    const { data, paths } = await call('lex_check_citation', { identifier: 'ECLI:EU:C:2020:559' }, () => ({ body: { success: true, identifierType: 'ecli' } }));
    expect(paths).toEqual(['/resolve']);
    expect(data).toMatchObject({ exists: 'unknown', inForce: 'unknown' });
    expect(data.notChecked[0]).toMatchObject({ call: 'lex_resolve', reason: 'unreadable_response' });
    expect(data.celex).toBeUndefined();
  });

  it('a 404 that is not the API\'s NOT_FOUND answer is unknown, not "does not exist"', async () => {
    const replies: Reply[] = [
      { status: 404, raw: '<html><body><h1>404 Not Found</h1>nginx</body></html>', headers: { 'content-type': 'text/html' } },
      { status: 404, body: { error: 'Not Found' } },
      { status: 404, body: { success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'No such route' } } },
    ];
    for (const reply of replies) {
      const { data, result } = await call('lex_check_citation', { identifier: '32016R0679' }, () => reply);
      expect(result.isError).toBeFalsy();
      expect(data).toMatchObject({ celex: '32016R0679', exists: 'unknown', inForce: 'unknown' });
      expect(data.notChecked[0]).toMatchObject({ call: 'lex_get_metadata', reason: 'unconfirmed_not_found' });
      expect(data.notChecked[0].note).toMatch(/not the API's answer about this document \(not its NOT_FOUND/);
      const national = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => reply);
      expect(national.data).toMatchObject({ exists: 'unknown' });
      const eli = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' }, () => reply);
      expect(eli.data).toMatchObject({ exists: 'unknown' });
      expect(eli.data.notChecked[0]).toMatchObject({ call: 'lex_resolve', reason: 'unconfirmed_not_found' });
    }
    // The legacy shape carries the code at the top level.
    const legacy = await call('lex_check_citation', { identifier: '32016R0697' }, () => ({ status: 404, body: { success: false, code: 'NOT_FOUND', error: 'No document found with CELEX number: 32016R0697' } }));
    expect(legacy.data.exists).toBe(false);
  });

  it('a 404 for a route the API does not have is unknown, never "does not exist"', async () => {
    const routeMissing: Reply[] = [
      { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Unknown API endpoint: POST /api/v2/documents/metadata', details: { reason: 'unknown_endpoint' } } } },
      // An API older than 2.27.0: the message alone.
      { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Unknown API endpoint: POST /api/v2/documents/metadata' } } },
    ];
    for (const reply of routeMissing) {
      const label = JSON.stringify(reply);
      const check = await call('lex_check_citation', { identifier: '32016R0679' }, () => reply);
      expect(check.data, label).toMatchObject({ celex: '32016R0679', exists: 'unknown', inForce: 'unknown' });
      expect(check.data.notChecked[0], label).toMatchObject({ call: 'lex_get_metadata', reason: 'unconfirmed_not_found' });
      expect(check.data.notChecked[0].error, label).toMatch(/does not offer this endpoint/);
      expect(check.text).not.toMatch(/"exists":false/);

      const withArticle = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, () => reply);
      expect(withArticle.data, label).toMatchObject({ exists: 'unknown' });

      const eli = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' }, () => reply);
      expect(eli.data, label).toMatchObject({ exists: 'unknown' });
      expect(eli.data.notChecked[0], label).toMatchObject({ call: 'lex_resolve', reason: 'unconfirmed_not_found' });
      expect(eli.data.notChecked[0].note, label).not.toMatch(/No CELEX was found/);

      const history = await call('lex_act_history', { celexNumber: '32016R0679' }, () => reply);
      expect(history.result.isError, label).toBeFalsy();
      expect(history.data.exists, label).toBe('unknown');
      expect(history.text).not.toMatch(/"exists":false/);
    }
    // A real document NOT_FOUND still answers exists: false on both tools.
    const missing = notFound('No document found with CELEX number: 32016R0697');
    expect((await call('lex_check_citation', { identifier: '32016R0697' }, () => missing)).data.exists).toBe(false);
    expect((await call('lex_act_history', { celexNumber: '32016R0697' }, (c) => (c.url.pathname.includes('cited-by') ? { body: { success: true, citedBy: [] } } : missing))).data.exists).toBe(false);
  });

  it('a date before a consolidated version\'s own date says nothing about the act', async () => {
    const { data } = await call('lex_check_citation', { identifier: '02016R0679-20160504', date: '2016-05-01' }, () => ({
      body: metadata({ celex: '02016R0679-20160504', celexNumber: '02016R0679-20160504', dateOfDocumentISO: '2016-05-04' }),
    }));
    expect(data.onDate).toMatchObject({ date: '2016-05-01', status: 'unknown' });
  });

  it('no published text: the article is unknown and the consolidated pointer is passed on', async () => {
    const ta = { available: false, reason: 'too_large', latestConsolidated: { celex: '02006R1907-20260622', date: '2026-06-22', source: 'cellar' } };
    const { data } = await call('lex_check_citation', { identifier: '32006R1907', article: '57' }, () => ({
      body: { success: true, document: { celex: '32006R1907', title: 'REACH', urls: {}, content: null, textAvailability: ta } },
    }));
    expect(data.exists).toBe(true);
    expect(data.article).toMatchObject({ requested: '57', found: 'unknown' });
    expect(data.article.note).toMatch(/No text was served for 32006R1907 \(too_large\)/);
    expect(data.basis.article).toBe('lex_get_document with articleId');
    expect(data.latestConsolidated).toEqual(ta.latestConsolidated);
    expect(data.textAvailability).toEqual(ta);
  });

  it('a consolidated CELEX is labelled, with its base act', async () => {
    const { data, calls } = await call('lex_check_citation', { identifier: '02016R0679-20160504' }, () => ({
      body: metadata({ celex: '02016R0679-20160504', celexNumber: '02016R0679-20160504', inForce: true }),
    }));
    expect(calls[0].body).toEqual({ celexNumber: '02016R0679-20160504' });
    expect(data).toMatchObject({ celex: '02016R0679-20160504', exists: true, consolidated: true, consolidatedAsOf: '2016-05-04', baseCelex: '32016R0679', inForce: true });
    expect(data.consolidatedNote).toMatch(/not the authentic text/);
    expect(data.basis.inForce).toMatch(/for 32016R0679/);
    expect(data.latestConsolidated).toBeUndefined();
  });

  it('a consolidated pointer the metadata carries is passed on', async () => {
    const latest = { celex: '02016R0679-20160504', date: '2016-05-04', source: 'cellar' };
    const { data } = await call('lex_check_citation', { identifier: '32016R0679' }, () => ({ body: metadata({ latestConsolidated: latest }) }));
    expect(data.latestConsolidated).toEqual(latest);
  });

  it('partial: resolved, but the read could not be paid for', async () => {
    const { data, result, paths } = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj', article: '17' }, (c) => (
      c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'eli', resolvedVia: 'eli-cellar', verified: true, celex: '32016R0679', urls: GDPR_URLS } }
        : exhausted()
    ));
    expect(result.isError).toBeFalsy();
    expect(paths).toEqual(['/resolve', '/documentContent']);
    expect(data).toMatchObject({ celex: '32016R0679', exists: 'unknown', inForce: 'unknown' });
    expect(data.notChecked).toEqual([{
      what: 'existence, title, in-force status, article', call: 'lex_get_document',
      reason: 'credits_exhausted', error: 'LexAPI error 402 (CREDITS_EXHAUSTED): Credit pool exhausted',
    }]);
    expect(data.title).toBeUndefined();
    expect(data.article).toBeUndefined();
  });

  it('partial: resolved, then the read failed upstream or was rate limited', async () => {
    for (const [reply, reason] of [
      [{ status: 504, body: { success: false, error: { code: 'TIMEOUT', message: 'Upstream EUR-Lex fetch timed out' } } }, 'timeout'],
      [{ status: 503, headers: { 'retry-after': '10' }, body: { success: false, error: { code: 'TIMEOUT', message: 'Upstream EUR-Lex fetch timed out' } } }, 'timeout'],
      [{ status: 502, body: { success: false, error: { code: 'UPSTREAM_ERROR', message: 'x' } } }, 'upstream_error'],
      [{ status: 503, headers: { 'retry-after': '10' }, body: { success: false, error: { code: 'UPSTREAM_ERROR', message: 'x' } } }, 'upstream_error'],
      [rateLimited(), 'rate_limited'],
    ] as const) {
      const { data } = await call('lex_check_citation', { identifier: 'ECLI:EU:C:2020:559' }, (c) => (
        c.url.pathname.endsWith('/resolve')
          ? { body: { success: true, identifierType: 'ecli', resolvedVia: 'ecli-corpus', verified: true, celex: '62018CJ0311', urls: {} } }
          : reply
      ));
      expect(data).toMatchObject({ celex: '62018CJ0311', exists: 'unknown' });
      expect(data.notChecked[0]).toMatchObject({ call: 'lex_get_metadata', reason });
    }
  });

  it('nothing obtained: the API error is returned as the error', async () => {
    const noCredits = await call('lex_check_citation', { identifier: '32016R0679' }, () => exhausted());
    expect(noCredits.result.isError).toBe(true);
    expect(noCredits.text).toMatch(/LexAPI error 402 \(CREDITS_EXHAUSTED\)/);
    const limited = await call('lex_check_citation', { identifier: 'ECLI:EU:C:2020:559' }, () => rateLimited());
    expect(limited.result.isError).toBe(true);
    expect(limited.text).toMatch(/Per-minute rate limit/);
    expect(limited.calls).toHaveLength(1);
    const badKey = await call('lex_check_citation', { identifier: '32016R0679' }, () => ({ status: 401, body: { error: 'Invalid API key' } }));
    expect(badKey.text).toMatch(/LexAPI error 401/);
  });

  const nationalDoc = (extra: Record<string, unknown> = {}) => ({
    success: true,
    document: {
      id: 'AT-NOR-10001597', jurisdiction: 'AT', language: 'de', documentKind: 'act', title: 'Datenschutzgesetz', documentType: 'Bundesgesetz',
      ecli: null, eli: null, dateOfDocument: '1999-08-17', version: 3, fetchedAt: '2026-10-01T00:00:00.000Z', validTo: null, inForce: null,
      decision: null, textBasis: 'consolidated', textAvailability: { available: true },
      attribution: 'Source: RIS (Rechtsinformationssystem des Bundes), CC BY 4.0. Not the authentic text.',
      content: { fullText: '…', articles: [
        { number: '§ 1', title: 'Grundrecht auf Datenschutz', section: null, text: 'Jedermann hat…', inForceFrom: '2018-05-25', inForceTo: null, details: {} },
        { number: '§ 17a', title: null, section: null, text: 'y', inForceFrom: null, inForceTo: null, details: {} },
      ] },
      ...extra,
    },
  });

  const AT_LIVE = { updatedAt: '2026-11-17T00:00:00.000Z', jurisdictions: [{ code: 'AT', name: 'Austria', live: true }, { code: 'FR', name: 'France', live: false }] };
  const isCoverage = (c: Call) => c.url.pathname.endsWith('/national/coverage');

  it('a national id: coverage (free) then one document read, attribution kept, no end of validity is unknown', async () => {
    const { data, paths } = await call('lex_check_citation', { identifier: 'at-nor-10001597', article: '§ 1' }, (c) => (isCoverage(c) ? { body: AT_LIVE } : {
      body: nationalDoc(), headers: { 'x-national-limit': '30', 'x-national-remaining': '12', 'x-national-reset': '2026-12-01T00:00:00.000Z' },
    }));
    expect(paths).toEqual(['/national/coverage', '/at/documents/AT-NOR-10001597']);
    expect(data).toMatchObject({ identifierType: 'national_id', id: 'AT-NOR-10001597', jurisdiction: 'AT', exists: true, title: 'Datenschutzgesetz', inForce: 'unknown' });
    expect(data.inForceNote).toMatch(/not a statement that it is in force/);
    expect(data.article).toMatchObject({ found: true, number: '§ 1', title: 'Grundrecht auf Datenschutz', inForceFrom: '2018-05-25' });
    expect(data.attribution).toMatch(/RIS/);
    expect(data.allowance).toEqual({ limit: 30, remaining: 12, resetsAt: '2026-12-01T00:00:00.000Z' });
  });

  it('a country that is not live is still asked; a country LexAPI does not list costs no document read', async () => {
    // Listed as not live: the API is still asked, and its refusal is reported as such.
    const notLive = await call('lex_check_citation', { identifier: 'FR-LEGI-1' }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Unknown API endpoint' } } }));
    expect(notLive.paths).toEqual(['/national/coverage', '/fr/documents/FR-LEGI-1']);
    expect(notLive.data).toMatchObject({ id: 'FR-LEGI-1', exists: 'unknown', inForce: 'unknown' });
    expect(notLive.data.notChecked[0]).toMatchObject({ call: 'lex_get_national_document', reason: 'unconfirmed_not_found' });
    expect(notLive.data.notChecked[0].note).toBe('lex_national_coverage lists FR as not live, and the document read was answered 404, so the document could not be looked up.');
    // An account that may read a country before it is live gets the document.
    const preview = await call('lex_check_citation', { identifier: 'FR-LEGI-1' }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { body: nationalDoc({ id: 'FR-LEGI-1', jurisdiction: 'FR' }) }));
    expect(preview.data).toMatchObject({ id: 'FR-LEGI-1', exists: true });
    // A failed coverage call is named, and the read gives its own answer.
    const noCoverage = await call('lex_check_citation', { identifier: 'AT-NOR-10001597' }, (c) => (isCoverage(c) ? { status: 500, body: { success: false, error: { code: 'INTERNAL', message: 'coverage failed' } } } : { body: nationalDoc() }));
    expect(noCoverage.data).toMatchObject({ exists: true });
    expect(noCoverage.data.coverage).toMatchObject({ call: 'lex_national_coverage', reason: 'upstream_error' });
    expect(noCoverage.data.coverage.note).toMatch(/was not checked/);
    const unlisted = await call('lex_check_citation', { identifier: 'XX-2016-679' }, () => ({ body: AT_LIVE }));
    expect(unlisted.paths).toEqual(['/national/coverage']);
    expect(unlisted.data.notChecked[0]).toMatchObject({ reason: 'not_listed', note: 'LexAPI lists no country XX, so this is not a national document id it can look up; no document read was made.' });
    // The coverage call is rate limited: the error, and no document read.
    const limited = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => rateLimited());
    expect(limited.result.isError).toBe(true);
    expect(limited.calls).toHaveLength(1);
  });

  it('identifier routing: a spaced CELEX prefix is a CELEX, "EU-…" is not a national id, an unknown shape is not sent', async () => {
    const spaced = await call('lex_check_citation', { identifier: 'celex: 32016R0679' }, () => ({ body: metadata() }));
    expect(spaced.paths).toEqual(['/documents/metadata']);
    expect(spaced.data).toMatchObject({ identifierType: 'celex', celex: '32016R0679', exists: true });
    for (const identifier of ['EU-2016/679', 'GDPR', 'Regulation 2016/679', 'EU-2016-679']) {
      const { data, calls } = await call('lex_check_citation', { identifier }, () => ({ body: metadata() }));
      expect(calls, identifier).toHaveLength(0);
      expect(data, identifier).toMatchObject({ identifierType: 'unrecognised', exists: 'unknown', inForce: 'unknown' });
      expect(data.notChecked[0].note).toMatch(/no call was made/);
    }
    // A mistyped CELEX is sent as it is: the read answers, without a resolve.
    const typo = await call('lex_check_citation', { identifier: '3206R0679' }, () => notFound('Document 3206R0679 does not exist on EUR-Lex'));
    expect(typo.paths).toEqual(['/documents/metadata']);
    expect(typo.data).toMatchObject({ celex: '3206R0679', exists: 'unknown' });
  });

  /** /resolve answering `celex` for a number with a tag, then the read of it. */
  const tagRoute = (celex: string, verified: boolean, read?: Reply) => (c: Call): Reply => (c.url.pathname.endsWith('/resolve')
    ? { body: { success: true, identifierType: 'celex', resolvedVia: 'celex', verified, celex, urls: {} } }
    : read ?? { body: metadata({ celex, celexNumber: celex }) });

  it('a CELEX with a variant tag (_SUM, _EXT) is resolved as given, and the document the API names is read', async () => {
    for (const [identifier, sent, celex] of [
      ['62018CJ0311_SUM', '62018CJ0311_SUM', '62018CJ0311'],
      ['celex:62018cj0311_res', '62018CJ0311_RES', '62018CJ0311'],
      ['62018CJ0311_RES_SUM', '62018CJ0311_RES_SUM', '62018CJ0311'],
      ['62025TJ0204_EXT', '62025TJ0204_EXT', '62025TJ0204_EXT'], // only the tagged document exists
    ]) {
      const { data, calls, paths } = await call('lex_check_citation', { identifier }, tagRoute(celex, true));
      expect(paths, identifier).toEqual(['/resolve', '/documents/metadata']);
      expect(calls[0].body, identifier).toEqual({ identifier: sent });
      expect(calls[1].body, identifier).toEqual({ celexNumber: celex });
      expect(data, identifier).toMatchObject({ identifier, identifierType: 'celex', celex, exists: true });
      expect(data.basis.celex, identifier).toBe('lex_resolve (celex; confirmed by a register)');
    }
    // A corrigendum, a consolidated version and a qualified act are other documents: read as given.
    for (const identifier of ['32013R0952R(04)', '02016R0679-20180524', '32019D0003(01)', '32016R0679_1', '32016R0679_ABCDE']) {
      const { data, calls } = await call('lex_check_citation', { identifier }, () => ({ body: metadata({ celex: identifier, celexNumber: identifier }) }));
      expect(calls[0].body, identifier).toEqual({ celexNumber: identifier });
      expect(data.basis.celex, identifier).toBe('the CELEX as given');
    }
  });

  it('a CELEX with a variant tag is never reported as absent', async () => {
    // Neither document found: the API's reason is passed on.
    const none = await call('lex_check_citation', { identifier: '32016R9999_SUM' }, () => notFound('Could not resolve identifier to a CELEX: 32016R9999_SUM. The Publications Office has no document 32016R9999.'));
    expect(none.paths).toEqual(['/resolve']);
    expect(none.data).toMatchObject({ identifierType: 'celex', exists: 'unknown', notChecked: [{ call: 'lex_resolve', reason: 'not_found', note: 'The number did not resolve to one document; the error says why.' }] });
    expect(none.data.notChecked[0].error).toContain('The Publications Office has no document 32016R9999');
    // The tag was cut without a lookup (an older API), and the plain number is not found.
    const gone = notFound('Document 62025TJ0204 does not exist on EUR-Lex');
    for (const identifier of ['62025TJ0204_EXT', 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:62025TJ0204_EXT&from=EN']) {
      for (const article of [undefined, '1']) {
        const { data } = await call('lex_check_citation', { identifier, article }, tagRoute('62025TJ0204', false, gone));
        expect(data, identifier).toMatchObject({ celex: '62025TJ0204', exists: 'unknown', inForce: 'unknown', basis: { celex: 'lex_resolve (celex; read off the identifier, not looked up)' } });
        expect(data.notChecked[0], identifier).toMatchObject({ reason: 'not_found', note: expect.stringMatching(/^Only the number without its tag was looked up/) });
      }
    }
    // A link without a tag: the read's 404 still says so.
    const plain = await call('lex_check_citation', { identifier: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R9999' }, tagRoute('32016R9999', false, notFound('Document 32016R9999 does not exist on EUR-Lex')));
    expect(plain.data).toMatchObject({ celex: '32016R9999', exists: false });
  });

  it('what the API can resolve is sent to it: a URL without a scheme, a uri= parameter, a bare ELI path', async () => {
    const resolveOk = (c: Call): Reply => (c.url.pathname.endsWith('/resolve')
      ? { body: { success: true, identifierType: 'url', resolvedVia: 'url', verified: false, celex: '32016R0679', urls: {} } }
      : { body: metadata() });
    for (const identifier of [
      'eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679',
      'www.eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32016R0679',
      'legal-content/EN/TXT/?uri=CELEX:32016R0679',
      'data.europa.eu/eli/reg/2016/679/oj',
      'eli/reg/2016/679/oj',
    ]) {
      const { data, paths, calls } = await call('lex_check_citation', { identifier }, resolveOk);
      expect(paths, identifier).toEqual(['/resolve', '/documents/metadata']);
      expect(calls[0].body).toEqual({ identifier });
      expect(data, identifier).toMatchObject({ celex: '32016R0679', exists: true });
    }
    // A CELEX with its usual prefixes is read as the CELEX, without a resolve.
    for (const identifier of ['uri=CELEX:32016R0679', 'CELEX/32016R0679', 'celex:32016r0679']) {
      const { data, paths } = await call('lex_check_citation', { identifier }, resolveOk);
      expect(paths, identifier).toEqual(['/documents/metadata']);
      expect(data.celex).toBe('32016R0679');
    }
  });

  it('a national id with letters outside ASCII is a national id', async () => {
    const id = 'AT-JUD-JJT-20200101-OGH0002-PRÄ0000-001';
    const { data, calls } = await call('lex_check_citation', { identifier: id.toLowerCase() }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { body: nationalDoc({ id, documentKind: 'decision' }) }));
    expect(decodeURIComponent(calls[1].url.pathname)).toBe(`/api/v1/at/documents/${id}`);
    expect(data).toMatchObject({ identifierType: 'national_id', id, exists: true });
  });

  it('a national id in decomposed form (NFD) is read in its composed form (NFC)', async () => {
    const id = 'AT-JUD-JJT-20200101-OGH0002-PRÄ0000-001';
    const nfd = id.normalize('NFD');
    expect(nfd).not.toBe(id);
    for (const identifier of [nfd, nfd.toLowerCase(), ` ${nfd} `]) {
      const { data, calls } = await call('lex_check_citation', { identifier }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { body: nationalDoc({ id, documentKind: 'decision' }) }));
      expect(calls[1].url.pathname).toBe(`/api/v1/at/documents/${encodeURIComponent(id)}`);
      expect(data).toMatchObject({ identifierType: 'national_id', id, exists: true });
    }
    // The composed id is sent as before.
    const same = await call('lex_check_citation', { identifier: id }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { body: nationalDoc({ id, documentKind: 'decision' }) }));
    expect(same.calls[1].url.pathname).toBe('/api/v1/at/documents/AT-JUD-JJT-20200101-OGH0002-PR%C3%840000-001');
  });

  it('a Slovenian decision id answered with its final dot restored is the same document; nothing else is', async () => {
    const reply = (returned: string) => (c: Call): Reply => (isCoverage(c)
      ? { body: { jurisdictions: [{ code: 'SI', live: true }, { code: 'AT', live: true }] } }
      : { body: nationalDoc({ id: returned, jurisdiction: returned.slice(0, 2), documentKind: 'decision' }) });
    const si = await call('lex_check_citation', { identifier: 'SI-JUD-UPRS-2025-I.U.727.2022' }, reply('SI-JUD-UPRS-2025-I.U.727.2022.'));
    expect(si.data).toMatchObject({ exists: true, identifier: 'SI-JUD-UPRS-2025-I.U.727.2022', id: 'SI-JUD-UPRS-2025-I.U.727.2022.' });
    expect(si.data.basis.id).toMatch(/final dot/);
    const act = await call('lex_check_citation', { identifier: 'SI-PRED-ZAKO1263' }, reply('SI-PRED-ZAKO1263.'));
    expect(act.data).toMatchObject({ exists: 'unknown' });
    expect(act.data.notChecked[0].reason).toBe('different_document');
    const at = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, reply('AT-NOR-1.'));
    expect(at.data.exists).toBe('unknown');
  });

  it('the description says what "unknown" and found: true mean', () => {
    const d = byName.lex_check_citation.description;
    expect(d).toMatch(/"unknown" when the check could not be made, which does not mean that the document or article does not exist/);
    expect(d).toMatch(/article\.found: true shows that the article unit is in the text compared, not that the citation supports a claim/);
    expect(d).toMatch(/For an EU act \(CELEX sector 3\), consolidationStatus says .*; "not_reported" means that the API did not say, not that none exists/);
  });

  it('a national id: a repealed act, a unit that is not there, a date after the end', async () => {
    const { data } = await call('lex_check_citation', { identifier: 'AT-NOR-10001597', article: '99', date: '2025-06-01' }, () => ({
      body: nationalDoc({ validTo: '2024-12-31', inForce: false }),
    }));
    expect(data).toMatchObject({ exists: true, inForce: false, validTo: '2024-12-31' });
    expect(data.article).toMatchObject({ requested: '99', found: false, checkedIn: 'AT-NOR-10001597' });
    expect(data.article.note).toMatch(/among the 2 numbered units.*written like "§ 1"/);
    expect(data.onDate).toEqual({ date: '2025-06-01', status: 'after_end_of_validity', endOfValidity: '2024-12-31' });
    const a = await call('lex_check_citation', { identifier: 'AT-NOR-10001597', article: '§17a' }, () => ({ body: nationalDoc() }));
    expect(a.data.article).toMatchObject({ found: true, number: '§ 17a' });
  });

  it('a national id: a paragraph part is not checked, and a document without units is unknown', async () => {
    const part = await call('lex_check_citation', { identifier: 'AT-NOR-10001597', article: '§ 1 (2)' }, () => ({ body: nationalDoc() }));
    expect(part.data.article).toMatchObject({ found: true, number: '§ 1' });
    expect(part.data.article.notChecked).toMatch(/"\(2\)": only the unit was looked up/);
    const decision = await call('lex_check_citation', { identifier: 'AT-NOR-10001597', article: '1' }, () => ({
      body: nationalDoc({ documentKind: 'decision', content: { fullText: '…', articles: [] } }),
    }));
    expect(decision.data.article).toMatchObject({ requested: '1', found: 'unknown' });
    expect(decision.data.article.note).toMatch(/held without numbered units/);
  });

  const units = (...numbers: string[]) => nationalDoc({ content: { fullText: '…', articles: numbers.map((number) => ({ number, title: null, section: null, text: 't', inForceFrom: null, inForceTo: null, details: {} })) } });
  const unit = async (article: string, ...numbers: string[]) => (await call('lex_check_citation', { identifier: 'AT-NOR-10001597', article }, () => ({ body: units(...numbers) }))).data.article;

  it('a national unit with a paragraph, point or sentence part is found; the part is not checked', async () => {
    for (const [form, rest] of [
      ['§ 5 Abs. 2', 'abs. 2'], ['§ 5 Z 3', 'z 3'], ['§ 5 Absatz 1 Satz 2', 'absatz 1 satz 2'], ['§ 5 (2)', '(2)'], ['§ 5, Abs. 2', ', abs. 2'], ['§5 lit. a', 'lit. a'],
    ]) {
      const a = await unit(form, '§ 4', '§ 5', '§ 6', '§ 56', '§ 52');
      expect(a, form).toMatchObject({ requested: form, found: true, number: '§ 5' });
      expect(a.notChecked, form).toBe(`"${rest}": only the unit was looked up, not a paragraph or point of it.`);
    }
    expect(await unit('Artikel 2 Abs. 1', 'Artikel 1', 'Artikel 2')).toMatchObject({ found: true, number: 'Artikel 2' });
    expect(await unit('§ 5 odst. 2', '§ 5')).toMatchObject({ found: true, number: '§ 5' });
    expect(await unit('5. člen', '4. člen', '5. člen')).toMatchObject({ found: true, number: '5. člen' });
    expect(await unit('§ 017', '§ 17')).toMatchObject({ found: true, number: '§ 17' });
  });

  it('a list, a range or an unreadable remainder is unknown, never a match or a miss', async () => {
    for (const form of ['§§ 5-6', '§ 5-6', 'Art. 5 und 17', '§ 5, 6', '§ 5 und 6', '§ 5 ff', '§ 5 bis 7', '§ 5 something', 'Anl. 2', '§ 5 a']) {
      const a = await unit(form, '§ 5', '§ 6', '§ 17', '§ 56', 'Anl. 1');
      expect(a, form).toMatchObject({ requested: form, found: 'unknown' });
      expect(a.note, form).toMatch(/could not be read as one unit/);
    }
  });

  it('ordinal marks and ordinal dots are not part of the number, on either side', async () => {
    for (const form of ['Artículo 1.º', 'art. 1º', 'Artículo 1', '1.º', '1', 'artículo 1.°', 'Art. 1.']) {
      expect(await unit(form, '1', '2'), form).toMatchObject({ found: true, number: '1' });
      expect(await unit(form, '1.º', '2.º'), form).toMatchObject({ found: true, number: '1.º' });
      expect(await unit(form, 'Artículo 1.º', 'Artículo 2.º'), form).toMatchObject({ found: true, number: 'Artículo 1.º' });
      expect(await unit(form, '1.', '2.'), form).toMatchObject({ found: true, number: '1.' });
    }
    expect(await unit('art. 2º', '1', '2')).toMatchObject({ found: true, number: '2' });
    expect(await unit('disposición 2ª', '1', '2')).toMatchObject({ found: 'unknown' });
    // A dot closing a stored number.
    expect(await unit('§ 5', '§ 4.', '§ 5.')).toMatchObject({ found: true, number: '§ 5.' });
    expect(await unit('§ 5. Abs. 2', '§ 5')).toMatchObject({ found: true, number: '§ 5' });
    expect(await unit('§ 9', '§ 4.', '§ 5.')).toMatchObject({ found: false });
  });

  it('a superscript, a fraction or a ligature is never read as a digit or a letter', async () => {
    for (const form of ['§ 5²', '§ 5½', '§ ５', '§ 5ª²', 'ﬁ 5', '§ 5 ²']) {
      const a = await unit(form, '§ 5', '§ 52', '§ 512');
      expect(a.found, form).toBe('unknown');
    }
    // On the stored side such a unit is not a match and not a miss.
    for (const stored of ['§ 5²', '§ 5½', '§ 5a²']) {
      expect((await unit('§ 5', '§ 4', stored)).found, stored).toBe('unknown');
      expect((await unit('§ 52', '§ 4', stored)).found, stored).toBe(false);
    }
  });

  it('a unit stored without a label does not answer for a label when a sibling carries another one', async () => {
    const mixed = await unit('§ 5', '5', 'Art. 5');
    expect(mixed).toEqual({ requested: '§ 5', found: 'unknown', note: 'Number 5 is written "5", "Art. 5" here, without the label asked for and under another one, so the unit meant could not be told.' });
    expect(await unit('Art. 5', '5', 'Art. 5')).toMatchObject({ found: true, number: 'Art. 5' });
    // A document that stores bare numbers only keeps matching.
    expect(await unit('§ 5', '4', '5')).toMatchObject({ found: true, number: '5' });
    expect(await unit('Artículo 5', '4', '5')).toMatchObject({ found: true, number: '5' });
  });

  it('a reference written exactly as the document writes a unit is found', async () => {
    expect(await unit('Anl. 1', '§ 5', 'Anl. 1')).toMatchObject({ found: true, number: 'Anl. 1' });
    expect(await unit('anl 1', '§ 5', 'Anl. 1')).toMatchObject({ found: true, number: 'Anl. 1' });
  });

  it('two units with one number: the label decides, and a bare number is unknown', async () => {
    const doc = ['Artikel 1', 'Artikel 2', '§ 1', '§ 2'];
    expect(await unit('§ 2', ...doc)).toMatchObject({ found: true, number: '§ 2' });
    expect(await unit('Artikel 2', ...doc)).toMatchObject({ found: true, number: 'Artikel 2' });
    expect(await unit('Art. 2 Abs. 1', ...doc)).toMatchObject({ found: true, number: 'Artikel 2' });
    const bare = await unit('2', ...doc);
    expect(bare).toMatchObject({ found: 'unknown' });
    expect(bare.note).toBe('Number 2 is carried by units with different labels ("Artikel 2", "§ 2"), so the one meant could not be told.');
    // A bare number with one label class in the document still matches.
    expect(await unit('2', 'Artikel 1', 'Artikel 2')).toMatchObject({ found: true, number: 'Artikel 2' });
  });

  it('§ and Art. number different units: a unit of that number under the other label is unknown, never a match', async () => {
    // An omnibus act: articles, and sections inside them.
    const omnibus = ['Art. 1', 'Art. 1 § 2', 'Art. 1 § 3', 'Art. 2'];
    const wrong = await unit('§ 2', ...omnibus);
    expect(wrong).toMatchObject({ requested: '§ 2', found: 'unknown' });
    expect(wrong.note).toBe('This document numbers units inside other units ("Art. 1 § 2"), so "§ 2" does not name one unit.');
    const nested = await unit('§ 3', ...omnibus);
    expect(nested).toMatchObject({ found: 'unknown' });
    expect(nested.note).toMatch(/"Art\. 1 § 3"/);
    expect(await unit('Art. 2', ...omnibus)).toMatchObject({ found: true, number: 'Art. 2' });
    expect(await unit('Art. 1 § 3', ...omnibus)).toMatchObject({ found: true, number: 'Art. 1 § 3' });
    // Without nesting: the other label alone.
    const section = await unit('§ 2', 'Art. 1', 'Art. 2');
    expect(section).toEqual({ requested: '§ 2', found: 'unknown', note: 'Number 2 is written "Art. 2" here, under another label than the one asked for; the two labels number different units.' });
    const article = await unit('Artikel 2', '§ 1', '§ 2');
    expect(article).toMatchObject({ found: 'unknown' });
    expect(article.note).toMatch(/Number 2 is written "§ 2" here, under another label/);
    expect(await unit('Čl. 2', '§ 1', '§ 2')).toMatchObject({ found: 'unknown' });
    expect(await unit('Art. 5 odst. 2', '§ 5')).toMatchObject({ found: 'unknown' });
  });

  it('a unit that exists in a form that was not read as one number is unknown, never a miss', async () => {
    // Inserted articles written "42.a" are read as 42a.
    for (const form of ['Art. 42a', '42a', 'člen 42a', '42.a člen', '42.a']) {
      expect(await unit(form, '42. člen', '42.a člen', '43. člen'), form).toMatchObject({ found: true, number: '42.a člen' });
      expect(await unit(form, '42', '42.a', '43'), form).toMatchObject({ found: true, number: '42.a' });
    }
    const range = await unit('§ 25', '§ 24', '§§ 25 bis 30 (weggefallen)', '§ 31');
    expect(range).toMatchObject({ found: 'unknown' });
    expect(range.note).toBe('No unit numbered 25 was read, but these units could not be read as one number and may hold it: "§§ 25 bis 30 (weggefallen)".');
    expect(await unit('§ 27', '§ 24', '§§ 25 bis 30 (weggefallen)', '§ 31')).toMatchObject({ found: 'unknown' });
    expect(await unit('§ 40', '§ 24', '§§ 25 bis 30 (weggefallen)', '§ 31')).toMatchObject({ found: false });
    const roman = await unit('Artikel 1', 'Artikel I', 'Artikel II', '§ 5');
    expect(roman).toMatchObject({ found: 'unknown' });
    expect(roman.note).toMatch(/"Artikel I", "Artikel II"/);
    const premier = await unit('Article 1', 'Article premier', 'Article 2');
    expect(premier).toMatchObject({ found: 'unknown' });
    expect(premier.note).toMatch(/"Article premier"/);
    // Text-only units are ignored, and the example comes from a unit that was read.
    const miss = await unit('§ 99', 'Präambel', '§ 1', 'Anlage');
    expect(miss).toMatchObject({ found: false });
    expect(miss.note).toMatch(/among the 1 numbered units.*written like "§ 1"/);
  });

  it('a unit that is not there is a miss only against units that could be compared', async () => {
    const miss = await unit('§ 99', '§ 1', '§ 2', 'Anl. 1');
    expect(miss).toEqual({
      requested: '§ 99', found: false, checkedIn: 'AT-NOR-10001597',
      note: 'No unit numbered 99 among the 2 numbered units of the text LexAPI holds (compared by number; they are written like "§ 1").',
    });
    const odd = await unit('§ 1', 'Erster Abschnitt', 'Präambel');
    expect(odd).toMatchObject({ found: 'unknown' });
    expect(odd.note).toMatch(/not in a form that could be compared/);
  });

  it('a national id LexAPI does not hold, and a country that is not live, are told apart', async () => {
    const missing = await call('lex_check_citation', { identifier: 'AT-NOR-999' }, () => ({
      status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'No document AT-NOR-999', details: { id: 'AT-NOR-999', jurisdiction: 'AT' } } },
    }));
    expect(missing.data).toMatchObject({ id: 'AT-NOR-999', exists: false, inForce: 'unknown' });
    const notLive = await call('lex_check_citation', { identifier: 'FR-LEGI-1' }, () => ({
      status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'Unknown API endpoint' } },
    }));
    expect(notLive.data).toMatchObject({ id: 'FR-LEGI-1', exists: 'unknown' });
    expect(notLive.data.notChecked[0].note).toMatch(/no route for FR.*not live/);
  });

  it('a payment past due: the first refused call ends the tool call, with the past-due text', async () => {
    for (const args of [{ identifier: 'AT-NOR-1' }, { identifier: '32016R0679', article: '17' }, { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj' }]) {
      const r = await call('lex_check_citation', args, () => pastDue());
      expect(r.calls, args.identifier).toHaveLength(1);
      expect(r.result.isError).toBe(true);
      expect(r.text).toBe(PAST_DUE_TEXT);
      expect(r.text).not.toMatch(NOT_PAST_DUE_WORDS);
    }
    // Refused after the free coverage call: the document read is the last call.
    const later = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, (c) => (isCoverage(c) ? { body: AT_LIVE } : pastDue()));
    expect(later.paths).toEqual(['/national/coverage', '/at/documents/AT-NOR-1']);
    expect(later.text).toBe(PAST_DUE_TEXT);
    // Refused after a resolve that was answered: reported as payment_past_due, never as plan.
    const partial = await call('lex_check_citation', { identifier: 'http://data.europa.eu/eli/reg/2016/679/oj', article: '17' }, (c) => (
      c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'eli', resolvedVia: 'eli-cellar', verified: true, celex: '32016R0679', urls: GDPR_URLS } }
        : pastDue()
    ));
    expect(partial.paths).toEqual(['/resolve', '/documentContent']);
    expect(partial.data.notChecked).toEqual([{ what: 'existence, title, in-force status, article', call: 'lex_get_document', reason: 'payment_past_due', error: PAST_DUE_TEXT }]);
    expect(partial.text).not.toMatch(NOT_PAST_DUE_WORDS);
  });

  it('the route 404 of a country that is not served is recognised by details.reason, only on the API\'s own NOT_FOUND', async () => {
    const reply = (body: unknown) => (c: Call) => (isCoverage(c) ? { body: AT_LIVE } : { status: 404, body });
    const marked = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, reply({ success: false, error: { code: 'NOT_FOUND', message: 'No such route.', details: { reason: 'unknown_endpoint' } } }));
    expect(marked.data.notChecked[0]).toMatchObject({ reason: 'unconfirmed_not_found', error: 'LexAPI error 404 (NOT_FOUND): No such route' });
    expect(marked.data.notChecked[0].note).toMatch(/no route for AT.*not live/);
    // The same mark on a 404 that is not the API's typed answer, another reason, and a proxy page.
    for (const body of [
      { error: 'Not Found', details: { reason: 'unknown_endpoint' } },
      { success: false, error: { code: 'GONE_AWAY', message: 'x', details: { reason: 'unknown_endpoint' } } },
      { success: false, error: { code: 'NOT_FOUND', message: 'No such version', details: { reason: 'version_not_held' } } },
    ]) {
      const r = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, reply(body));
      expect(r.data.exists, JSON.stringify(body)).toBe('unknown');
      expect(r.data.notChecked[0].note, JSON.stringify(body)).toMatch(/was not the API's own answer about this document id/);
      expect(r.data.notChecked[0].note).not.toMatch(/not live/);
    }
    const proxy = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, (c) => (isCoverage(c) ? { body: AT_LIVE } : { status: 404, raw: '<html>Not Found</html>' }));
    expect(proxy.data.notChecked[0].note).toMatch(/was not the API's own answer about this document id/);
  });

  it('a national id behind a plan gate, or withdrawn, is the API error', async () => {
    const gated = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => tierForbidden());
    expect(gated.result.isError).toBe(true);
    expect(gated.text).toMatch(/LexAPI error 403 \(TIER_FORBIDDEN\).*plan or subscription does not allow/);
    const used = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => allowanceExhausted());
    expect(used.text).toMatch(/monthly allowance of national-law calls/);
    const gone = await call('lex_check_citation', { identifier: 'AT-NOR-1' }, () => ({
      status: 410, body: { success: false, error: { code: 'DOCUMENT_WITHDRAWN', message: 'Withdrawn', details: { id: 'AT-NOR-1', jurisdiction: 'AT' } } },
    }));
    expect(gone.result.isError).toBe(true);
    expect(gone.text).toMatch(/withdrawn by its source/);
  });
});

describe('lex_act_history', () => {
  const edge = (celexNumber: string, citationType: string, title: string | null = `Title of ${celexNumber}`) => ({
    id: celexNumber, celexNumber, jurisdiction: 'EU', documentKind: 'act', title, citationCount: 1,
    citations: [{ citationType, contextSnippet: null, extractedAt: '2026-09-01T00:00:00.000Z', provenance: 'cellar', resolution: null }],
  });
  const citedBy = (groups: unknown[], extra: Record<string, unknown> = {}) => ({
    success: true, targetDocument: '32006R1907', totalCitations: groups.length, totalEdges: groups.length, limit: 100, offset: 0,
    citedBy: groups, relationSync: { source: 'cellar', status: 'fresh', syncedAt: '2026-11-15T00:00:00.000Z' }, ...extra,
  });
  const GROUPS = [
    edge('32020R0878', 'amendment'),
    edge('32024R2865', 'amendment'),
    edge('32006R1907R(01)', 'corrigendum', null),
    edge('32018R0589', 'amendment'),
    edge('32025R0100', 'repeal'),
  ];
  const act = (extra: Record<string, unknown> = {}) => metadata({ celex: '32006R1907', celexNumber: '32006R1907', title: 'REACH', dateOfDocumentISO: '2006-12-18', ...extra });
  const route = (handlers: { edges?: Reply; act?: Reply; dated?: (celex: string) => Reply }) => (c: Call): Reply => {
    if (c.url.pathname.includes('/citations/cited-by/')) return handlers.edges ?? { body: citedBy(GROUPS) };
    const celex = String((c.body as { celexNumber?: string }).celexNumber);
    if (celex === '32006R1907') return handlers.act ?? { body: act() };
    return handlers.dated ? handlers.dated(celex) : notFound('unexpected');
  };

  it('an act that only supplements is not an amendment, and a correction notice never is', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges: { body: citedBy([
      edge('32026R1770', 'amendment', 'Commission Delegated Regulation (EU) 2026/1770 supplementing Regulation (EU) 2023/1542'),
      edge('32024R0001', 'amendment', 'Regulation supplementing Regulation (EU) 2023/1542 and amending Directive 2008/98/EC'),
      edge('32008L0048R(01)', 'amendment'),
    ]) } }));
    expect(Object.fromEntries(Object.entries(data.changes).map(([k, v]) => [k, (v as any[]).map((c) => c.celex)]))).toMatchObject({
      amendments: ['32024R0001'], corrigenda: ['32008L0048R(01)'], supplementedBy: ['32026R1770'],
    });
  });

  it('amendments, corrigenda and repeals in one result, with the 2.19.0 label', async () => {
    const { data, calls, paths } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({
      act: { body: act({ inForce: true, endOfValidity: '2030-12-31' }) },
    }));
    expect(paths).toEqual(['/citations/cited-by/32006R1907', '/documents/metadata']);
    expect(calls[0].url.searchParams.get('citationType')).toBe('repeal,amendment,corrigendum');
    expect(calls[0].url.searchParams.get('limit')).toBe('100');
    expect(data).toMatchObject({ celex: '32006R1907', title: 'REACH', inForce: true, endOfValidity: '2030-12-31', consolidatedVersions: 'not_reported' });
    expect(data.changes.repeals).toEqual([{ celex: '32025R0100', title: 'Title of 32025R0100', celexYear: 2025, provenance: ['cellar'] }]);
    expect(data.changes.amendments.map((c: any) => c.celex)).toEqual(['32024R2865', '32020R0878', '32018R0589']);
    expect(data.changes.corrigenda).toEqual([{ celex: '32006R1907R(01)', provenance: ['cellar'] }]); // no year of its own
    expect(data.counts).toEqual({ relations: 5, read: 5 });
    expect(data.completeness.relationSync.status).toBe('fresh');
    expect(data.completeness.note).toMatch(/refreshed from the Publications Office/);
    expect(data.incomplete).toBeUndefined();
    expect(data.basis.changes).toBe('lex_cited_by with citationType amendment, corrigendum, repeal');
  });

  it('an API without the in-force fields: status unknown, end of validity absent', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({}));
    expect(data.inForce).toBe('unknown');
    expect(data.inForceNote).toMatch(/No in-force status was returned/);
    expect(data.endOfValidity).toBeUndefined();
    expect(data.basis.inForce).toBeUndefined();
  });

  it('since: by CELEX year for free, exactly for the entries whose date is read', async () => {
    const byYear = await call('lex_act_history', { celexNumber: '32006R1907', since: '2024-06-01' }, route({}));
    expect(byYear.calls).toHaveLength(2);
    expect(byYear.data.changes.amendments.map((c: any) => c.celex)).toEqual(['32024R2865']);
    expect(byYear.data.changes.repeals.map((c: any) => c.celex)).toEqual(['32025R0100']);
    expect(byYear.data.changes.corrigenda).toHaveLength(1); // cannot be placed without a date
    expect(byYear.data.since).toMatchObject({ date: '2024-06-01', removedAsEarlier: 2 });
    expect(byYear.data.since.note).toMatch(/3 kept entries have no document date read/);

    const dated = await call('lex_act_history', { celexNumber: '32006R1907', since: '2024-06-01', dates: 2 }, route({
      dated: (celex) => ({ body: metadata({ celex, dateOfDocumentISO: celex === '32024R2865' ? '2024-03-11' : '2007-05-29' }) }),
    }));
    // The two the year cannot place are read first: the corrigendum and the 2024 act.
    expect(dated.calls.slice(2).map((c) => (c.body as any).celexNumber).sort()).toEqual(['32006R1907R(01)', '32024R2865']);
    expect(dated.data.changes.amendments).toEqual([]);
    expect(dated.data.changes.corrigenda).toEqual([]);
    expect(dated.data.changes.repeals.map((c: any) => c.celex)).toEqual(['32025R0100']);
    expect(dated.data.since.removedAsEarlier).toBe(4);
    expect(dated.data.counts.datesRead).toBe(2);
  });

  it('dates without since: the newest entries are dated and sorted by date', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907', dates: 1 }, route({
      dated: (celex) => ({ body: metadata({ celex, dateOfDocumentISO: '2025-01-20' }) }),
    }));
    expect(data.changes.repeals).toEqual([{ celex: '32025R0100', title: 'Title of 32025R0100', date: '2025-01-20', provenance: ['cellar'] }]);
    expect(data.changes.amendments[0]).toMatchObject({ celex: '32024R2865', celexYear: 2024 });
  });

  it('a consolidated CELEX is read as its base act', async () => {
    const { data, paths } = await call('lex_act_history', { celexNumber: '02006R1907-20260622' }, route({}));
    expect(paths[0]).toBe('/citations/cited-by/32006R1907');
    expect(data).toMatchObject({ celex: '32006R1907', requested: '02006R1907-20260622' });
  });

  it('a CELEX with a variant tag (_SUM, _RES) is read as the act without it', async () => {
    for (const [given, requested] of [['32006R1907_SUM', '32006R1907_SUM'], ['celex:32006r1907_sum', '32006R1907_SUM'], ['32006R1907_RES', '32006R1907_RES']]) {
      const { data, paths } = await call('lex_act_history', { celexNumber: given }, route({}));
      expect(paths[0], given).toBe('/citations/cited-by/32006R1907');
      expect(data, given).toMatchObject({ celex: '32006R1907', requested });
      expect(data.basis.celex, given).toBe(`the CELEX as given, without its ${requested.slice(-4)} tag (a summary or rendition of the same document)`);
    }
    const gone = await call('lex_act_history', { celexNumber: '32006R1907_SUM' }, route({ act: notFound('Document 32006R1907 does not exist on EUR-Lex') }));
    expect(gone.data).toMatchObject({ celex: '32006R1907', requested: '32006R1907_SUM', exists: 'unknown', note: expect.stringMatching(/^Only the number without its tag was looked up/) });
    expect(gone.data.basis.celex).toMatch(/without its _SUM tag/);
    const plain = await call('lex_act_history', { celexNumber: '32006R1907' }, route({}));
    expect(plain.data.basis).not.toHaveProperty('celex');
    const both = await call('lex_act_history', { celexNumber: '02006R1907-20260622_SUM' }, route({}));
    expect(both.paths[0]).toBe('/citations/cited-by/32006R1907');
    expect(both.data).toMatchObject({ celex: '32006R1907', requested: '02006R1907-20260622_SUM' });
    // A corrigendum or a suffix that is not such a tag is another document: read as given.
    for (const given of ['32013R0952R(04)', '32006R1907_1', '32006R1907_ABCDE']) {
      const { data, paths } = await call('lex_act_history', { celexNumber: given }, route({}));
      expect(decodeURIComponent(paths[0]), given).toBe(`/citations/cited-by/${given}`);
      expect(data.celex, given).toBe(given);
      expect(data, given).not.toHaveProperty('requested');
    }
  });

  it('consolidated pointers are shown when the metadata carries them', async () => {
    const latest = { celex: '02006R1907-20260622', date: '2026-06-22', source: 'cellar' };
    const upcoming = { celex: '02006R1907-20270101', date: '2027-01-01', source: 'cellar' };
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ act: { body: act({ latestConsolidated: latest, upcomingConsolidated: upcoming }) } }));
    expect(data.latestConsolidated).toEqual(latest);
    expect(data.upcomingConsolidated).toEqual(upcoming);
    expect(data.consolidatedVersions).toBeUndefined();
    expect(data.basis.consolidated).toMatch(/not a full list/);
  });

  it('relations served without a refresh, and more pages, are said', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907', limit: 5 }, route({
      edges: { body: citedBy(GROUPS, { totalEdges: 42, limit: 5, relationSync: { source: 'cellar', status: 'pending', syncedAt: '2026-10-01T00:00:00.000Z' } }) },
    }));
    expect(data.completeness.note).toMatch(/without a refresh.*may be missing/);
    expect(data.counts).toEqual({ relations: 42, read: 5 });
    expect(data.more).toMatch(/Relations 1–5 of 42 read.*offset 5/);
  });

  it('partial: the relations failed, the act is still returned', async () => {
    const { data, result } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({
      edges: { status: 500, body: { success: false, code: 'INTERNAL', error: 'Failed to fetch citations' } },
      act: { body: act({ inForce: true }) },
    }));
    expect(result.isError).toBeFalsy();
    expect(data).toMatchObject({ title: 'REACH', inForce: true });
    expect(data.changes).toBeUndefined();
    expect(data.incomplete).toEqual([{
      part: 'the changes: amendments, corrigenda, repeals', call: 'lex_cited_by',
      reason: 'upstream_error', error: 'LexAPI error 500 (INTERNAL): Failed to fetch citations',
    }]);
  });

  it('partial: credits ran out after the relations; no further call is made', async () => {
    const { data, calls } = await call('lex_act_history', { celexNumber: '32006R1907', dates: 3 }, route({ act: exhausted() }));
    expect(calls).toHaveLength(2); // the three date reads were not started
    expect(data.changes.amendments).toHaveLength(3);
    expect(data.inForce).toBe('unknown');
    expect(data.title).toBeUndefined();
    expect(data.stopped.reason).toBe('credits_exhausted');
    expect(data.stopped.detail).toMatch(/monthly LexAPI credit pool is exhausted/);
    expect(data.incomplete[0]).toMatchObject({ call: 'lex_get_metadata', reason: 'credits_exhausted' });
    expect(data.incomplete[1].part).toMatch(/document dates/);
    expect(data.changes.repeals[0].dateNotRead).toMatchObject({ reason: 'credits_exhausted' });
    expect(data.changes.repeals[0].dateNotRead.error).toMatch(/^not run/);
  });

  it('a payment past due: one call, the past-due text; after the relations, no further call', async () => {
    const first = await call('lex_act_history', { celexNumber: '32006R1907', dates: 3 }, () => pastDue());
    expect(first.calls).toHaveLength(1);
    expect(first.result.isError).toBe(true);
    expect(first.text).toBe(PAST_DUE_TEXT);
    const { data, calls, text } = await call('lex_act_history', { celexNumber: '32006R1907', dates: 3 }, route({ act: pastDue() }));
    expect(calls).toHaveLength(2); // the three date reads were not started
    expect(data.stopped).toEqual({ reason: 'payment_past_due', detail: PAST_DUE_TEXT });
    expect(data.incomplete[0]).toMatchObject({ call: 'lex_get_metadata', reason: 'payment_past_due', error: PAST_DUE_TEXT });
    expect(data.changes.repeals[0].dateNotRead).toEqual({ reason: 'payment_past_due', error: 'not run: an earlier call of this tool call ended with payment_past_due' });
    expect(text).not.toMatch(NOT_PAST_DUE_WORDS);
  });

  it('partial: a date read hits the rate limit, the rest are not started', async () => {
    let dated = 0;
    const { data, calls } = await call('lex_act_history', { celexNumber: '32006R1907', dates: 4 }, route({
      dated: (celex) => (dated++ === 0 ? { body: metadata({ celex, dateOfDocumentISO: '2025-01-20' }) } : rateLimited()),
    }));
    expect(calls).toHaveLength(4);
    expect(data.counts.datesRead).toBe(1);
    expect(data.stopped.reason).toBe('rate_limited');
    const all = [...data.changes.repeals, ...data.changes.amendments, ...data.changes.corrigenda];
    expect(all.filter((c: any) => c.dateNotRead).map((c: any) => c.dateNotRead.reason)).toEqual(['rate_limited', 'rate_limited', 'rate_limited']);
  });

  it('an absent refresh status is said to be absent, and the repeal typing is in the note', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges: { body: citedBy([], { relationSync: undefined }) } }));
    expect(data.completeness.relationSync).toBeUndefined();
    expect(data.completeness.note).toMatch(/The refresh status of the relations was not reported\.$/);
    expect(data.completeness.note).not.toMatch(/without a refresh/);
    expect(data.completeness.note).toMatch(/A partial repeal is typed as an amendment, so an empty repeals list does not exclude one/);
    expect(byName.lex_act_history.description).toMatch(/from LexAPI's citation graph/);
    expect(byName.lex_act_history.description).not.toMatch(/as the Publications Office records them/);
  });

  it('every result carries the completeness caveat, also an empty list and a failed list', async () => {
    const caveat = /may be incomplete: an empty or short list is not proof that nothing changed/;
    const full = await call('lex_act_history', { celexNumber: '32006R1907' }, route({}));
    expect(full.data.completeness.note).toMatch(caveat);
    const empty = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges: { body: citedBy([]) } }));
    expect(empty.data.changes).toEqual({ repeals: [], amendments: [], corrigenda: [] });
    expect(empty.data.completeness.note).toMatch(caveat);
    const pending = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges: { body: citedBy([], { relationSync: { source: 'cellar', status: 'pending', syncedAt: null } }) } }));
    expect(pending.data.completeness.note).toMatch(caveat);
    const failed = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges: { status: 500, body: { success: false, code: 'INTERNAL', error: 'x' } } }));
    expect(failed.data.completeness.note).toMatch(caveat);
  });

  it('an act the API says does not exist is not shown as an act without changes', async () => {
    const { data, result } = await call('lex_act_history', { celexNumber: '32006R1970' }, (c) => (
      c.url.pathname.includes('/citations/cited-by/')
        ? { body: citedBy([], { targetDocument: '32006R1970' }) }
        : notFound('Document 32006R1970 does not exist on EUR-Lex')
    ));
    expect(result.isError).toBeFalsy();
    expect(data).toEqual({
      celex: '32006R1970', exists: false, inForce: 'unknown',
      basis: { exists: 'lex_get_metadata: LexAPI error 404 (NOT_FOUND): Document 32006R1970 does not exist on EUR-Lex' },
    });
    // Also when the relations call failed.
    const both = await call('lex_act_history', { celexNumber: '32006R1970' }, (c) => (
      c.url.pathname.includes('/citations/cited-by/') ? { status: 500, body: { success: false, code: 'INTERNAL', error: 'x' } } : notFound('Document 32006R1970 does not exist on EUR-Lex')
    ));
    expect(both.data.exists).toBe(false);
    expect(both.data.changes).toBeUndefined();
  });

  it('existence that was not confirmed is said: a failed, unreadable or mismatched metadata answer', async () => {
    const replies: Array<[Reply, string]> = [
      [{ status: 504, body: { success: false, error: { code: 'TIMEOUT', message: 'timed out' } } }, 'timeout'],
      [{ status: 503, headers: { 'retry-after': '10' }, body: { success: false, error: { code: 'TIMEOUT', message: 'timed out' } } }, 'timeout'],
      [{ status: 404, raw: '<html>404</html>', headers: { 'content-type': 'text/html' } }, 'unconfirmed_not_found'],
      [{ body: { success: true } }, 'unreadable_response'],
      [{ body: metadata({ celex: '32016R0680', celexNumber: '32016R0680', title: 'Another act' }) }, 'different_document'],
    ];
    for (const [reply, reason] of replies) {
      const { data } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ act: reply }));
      expect(data.exists, reason).toBe('unknown');
      expect(data.inForce).toBe('unknown');
      expect(data.title).toBeUndefined();
      expect(data.incomplete[0]).toMatchObject({ call: 'lex_get_metadata', reason });
      expect(data.incomplete[0].part).toMatch(/whether it exists \(not confirmed\)/);
      expect(data.changes.amendments).toHaveLength(3);
    }
    const ok = await call('lex_act_history', { celexNumber: '32006R1907' }, route({}));
    expect(ok.data.exists).toBe(true);
  });

  it('an unreadable or empty 200 for the relations is a failed part, not "no changes"', async () => {
    const replies: Reply[] = [
      { raw: '' }, { raw: '<html>OK</html>', headers: { 'content-type': 'text/html' } }, { body: { success: true } },
      { body: { success: false, citedBy: [] } }, { body: { success: true, citedBy: 'none' } }, { body: [] },
    ];
    for (const edges of replies) {
      const { data, result } = await call('lex_act_history', { celexNumber: '32006R1907' }, route({ edges }));
      expect(result.isError).toBeFalsy();
      expect(data.changes).toBeUndefined();
      expect(data.title).toBe('REACH');
      expect(data.incomplete).toEqual([{
        part: 'the changes: amendments, corrigenda, repeals', call: 'lex_cited_by',
        reason: 'unreadable_response', error: 'the answer was not readable: it carried no citedBy list',
      }]);
    }
    // Both answers unreadable: still a result that says so, with nothing claimed.
    const both = await call('lex_act_history', { celexNumber: '32006R1907' }, () => ({ raw: '' }));
    expect(both.data).toMatchObject({ celex: '32006R1907', exists: 'unknown', inForce: 'unknown' });
    expect(both.data.changes).toBeUndefined();
    expect(both.data.incomplete.map((i: any) => i.reason)).toEqual(['unreadable_response', 'unreadable_response']);
  });

  it('a date is taken only from an answer about the listed act', async () => {
    const { data } = await call('lex_act_history', { celexNumber: '32006R1907', dates: 2 }, route({
      dated: (celex) => (celex === '32025R0100'
        ? { body: metadata({ celex: '32016R0679', celexNumber: '32016R0679', dateOfDocumentISO: '2016-04-27' }) }
        : { body: { success: true } }),
    }));
    expect(data.changes.repeals[0].date).toBeUndefined();
    expect(data.changes.repeals[0]).toMatchObject({ celex: '32025R0100', celexYear: 2025, dateNotRead: { reason: 'different_document' } });
    expect(data.changes.repeals[0].dateNotRead.error).toBe('32025R0100 was asked for and the answer is about 32016R0679, so its date was not used.');
    expect(data.changes.amendments[0].dateNotRead.error).toBe('The answer carried no document, so the date was not read.');
    expect(data.changes.amendments[0].dateNotRead.reason).toBe('unreadable_response');
    expect(data.counts.datesRead).toBeUndefined();
  });

  it('nothing obtained: the API error is returned as the error', async () => {
    const { result, text, calls } = await call('lex_act_history', { celexNumber: '32006R1907' }, () => exhausted(1));
    expect(result.isError).toBe(true);
    expect(text).toMatch(/LexAPI error 402 \(CREDITS_EXHAUSTED\)/);
    expect(calls).toHaveLength(1);
  });
});

describe('lex_research', () => {
  const legis = (n: number, extra: Record<string, unknown> = {}) => ({
    law_id: '32016R0679', article_ref: `art_${n}`, law_title: 'GDPR', score: 0.9 - n / 100, language: 'en', snippet: `EU article ${n}`, ...extra,
  });
  const euCase = (score: number) => ({
    case_name: 'Schrems II', case_number: 'C-311/18', ecli: 'ECLI:EU:C:2020:559', court: 'Court of Justice', decision_date: '2020-07-16',
    score, summary: 's'.repeat(900), metadata: { celex_id: '62018CJ0311', document_type: 'judgment' },
  });
  const ATTRIBUTION = 'Source: RIS, CC BY 4.0. Not the authentic text.';
  const natLegis = (code: string, score: number, extra: Record<string, unknown> = {}) => ({
    law_id: `${code}-NOR-1`, documentId: `${code}-NOR-1`, jurisdiction: code, article_ref: '§ 1', law_title: 'Datenschutzgesetz', score,
    snippet: 'Jedermann hat…', in_force: true, valid_from: '2018-05-25', valid_to: null, law_type: null, attribution: ATTRIBUTION,
    document: { id: `${code}-NOR-1`, jurisdiction: code, documentKind: 'act', title: 'Datenschutzgesetz', documentType: 'Bundesgesetz' }, ...extra,
  });
  const natCase = (code: string, score: number) => ({
    documentId: `${code}-JUD-1`, jurisdiction: code, score, court: 'OGH', case_number: '6 Ob 1/20', snippet: 'Der Kläger…', attribution: ATTRIBUTION,
    document: { id: `${code}-JUD-1`, jurisdiction: code, documentKind: 'decision', title: null, ecli: 'ECLI:AT:OGH0002:2020:1', dateOfDocument: '2020-03-01' },
  });
  const coverage = (rows: Array<[string, boolean]>) => ({
    updatedAt: '2026-11-17T00:00:00.000Z',
    jurisdictions: rows.map(([code, live]) => ({ code, name: code, live, semanticSearch: { legislation: true, caseLaw: true } })),
  });
  const kindOf = (c: Call) => (c.url.pathname.endsWith('/legislation/semantic') ? 'legislation' : 'case_law');
  const isCoverageCall = (c: Call) => c.url.pathname.endsWith('/national/coverage');
  const codeOf = (c: Call) => { const m = /\/api\/v1\/([a-z]{2})\//.exec(c.url.pathname); return m ? m[1] : 'eu'; };
  const allowance = { 'x-national-limit': '30', 'x-national-remaining': '27', 'x-national-reset': '2026-12-01T00:00:00.000Z' };

  it('a national route the API does not have keeps the API\'s words and the live-country note; an EU one names the base URL', async () => {
    const routeMissing = (c: Call) => ({
      status: 404,
      body: { success: false, error: { code: 'NOT_FOUND', message: `Unknown API endpoint: POST ${c.url.pathname}`, details: { reason: 'unknown_endpoint' } } },
    });
    const forbidden = { status: 403, body: { success: false, code: 'TIER_FORBIDDEN', error: 'Coverage is not included in your plan' } };
    const nationalChecks: Array<[string, (c: Call) => Reply]> = [
      ['coverage refused', (c) => (isCoverageCall(c) ? forbidden : routeMissing(c))],
      ['coverage lists ES as live', (c) => (isCoverageCall(c) ? { body: coverage([['ES', true]]) } : routeMissing(c))],
    ];
    for (const [label, reply] of nationalChecks) {
      const { data } = await call('lex_research', { query: 'protección de datos', jurisdictions: ['es'] }, reply);
      expect(data.sources, label).toHaveLength(2);
      for (const s of data.sources) {
        expect(s, label).toMatchObject({ jurisdiction: 'ES', status: 'failed', reason: 'unconfirmed_not_found' });
        expect(s.error, label).toMatch(/^LexAPI error 404 \(NOT_FOUND\): Unknown API endpoint: POST \/api\/v1\/es\//);
        expect(s.error, label).not.toMatch(/LEXAPI_BASE_URL|does not offer this endpoint/);
        expect(s.note, label).toBe('LexAPI has no route for ES: the country may not be live (lex_national_coverage lists the live ones).');
      }
    }
    // Listed as not live: not run, as before.
    const notLive = await call('lex_research', { query: 'protección de datos', jurisdictions: ['es'] }, (c) => (isCoverageCall(c) ? { body: coverage([['ES', false]]) } : routeMissing(c)));
    expect(notLive.paths).toEqual(['/national/coverage']);
    for (const s of notLive.data.sources) expect(s).toMatchObject({ status: 'not_run', reason: 'not_live' });
    // An EU route: the deployment text.
    const eu = await call('lex_research', { query: 'right to erasure' }, routeMissing);
    for (const s of eu.data.sources) {
      expect(s).toMatchObject({ jurisdiction: 'EU', status: 'failed', reason: 'unconfirmed_not_found' });
      expect(s.error).toMatch(/does not offer this endpoint \(check LEXAPI_BASE_URL\)/);
      expect(s.note).toBeUndefined();
    }
  });

  it('default: EU legislation and EU case law, merged by score, with in-force labels', async () => {
    const { data, calls, paths } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1, { inForce: true }), legis(2, { law_id: '31995L0046', inForce: false, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' }), legis(3)] } }
      : { body: { success: true, results: [euCase(0.885)] } }));
    expect(paths.sort()).toEqual(['/legislation/semantic', '/search/semantic']);
    expect(calls[0].body).toEqual({ query: 'right to erasure', limit: 5 });
    expect(data.searches).toEqual({ requested: 2, ok: 2 });
    expect(data.results.map((h: any) => [h.jurisdiction, h.kind, h.score])).toEqual([
      ['EU', 'legislation', 0.89], ['EU', 'case_law', 0.885], ['EU', 'legislation', 0.88], ['EU', 'legislation', 0.87],
    ]);
    expect(data.results[0]).toMatchObject({ law_id: '32016R0679', article_ref: 'art_1', inForce: true });
    expect(data.results[2]).toMatchObject({ law_id: '31995L0046', inForce: false, notInForceReason: 'no_longer_in_force', endOfValidity: '2018-05-24' });
    expect(data.results[3].inForce).toBe('unknown'); // no label on this hit
    expect(data.results[1]).toMatchObject({ celex: '62018CJ0311', ecli: 'ECLI:EU:C:2020:559' });
    expect(data.results[1].inForce).toBeUndefined(); // case law has no in-force status
    expect(data.results[1].summary.length).toBeLessThanOrEqual(500);
    expect(data.sources).toEqual([
      { jurisdiction: 'EU', kind: 'legislation', call: 'lex_semantic_legislation', status: 'ok', hits: 3 },
      { jurisdiction: 'EU', kind: 'case_law', call: 'lex_semantic_case_law', status: 'ok', hits: 1 },
    ]);
    expect(data.incomplete).toBeUndefined();
    expect(data.inForceNote).toMatch(/"unknown" means none was reported\. On an EU hit it is the act's/);
    expect(data.scoreNote).toMatch(/separate indexes/);
  });

  it('hits above the floor carry no below-floor marks; minScore is reported', async () => {
    const { data } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1), legis(2)] } }
      : { body: { success: true, results: [euCase(0.8)] } }));
    expect(data.minScore).toBe(0.7);
    expect(data.belowMinScore).toBeUndefined();
    for (const h of data.results) expect('belowMinScore' in h).toBe(false);
    for (const s of data.sources) expect(s.hitsBelowMinScore).toBeUndefined();
  });

  it('a search that found nothing at the floor: its closest matches are marked, ranked last and named at the top level', async () => {
    const hint = 'Best-effort results below your `min_score` (0.70) — top score 0.68.';
    const { data } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'de'], kinds: ['legislation'], limit: 3 }, (c) => {
      if (isCoverageCall(c)) return { body: coverage([['DE', true]]) };
      return codeOf(c) === 'de'
        ? { body: { success: true, hint, results: [natLegis('DE', 0.68), natLegis('DE', 0.6999), natLegis('DE', 0.56)] } }
        : { body: { success: true, results: [legis(15), legis(18)] } }; // 0.75, 0.72
    });
    expect(data.results.map((h: any) => [h.jurisdiction, h.score, h.belowMinScore])).toEqual([
      ['EU', 0.75, undefined], ['EU', 0.72, undefined], ['DE', 0.699, true], ['DE', 0.68, true], ['DE', 0.56, true],
    ]);
    expect(data.sources[1]).toMatchObject({ jurisdiction: 'DE', status: 'ok', hits: 3, hitsBelowMinScore: 3, hint });
    expect(data.sources[0].hitsBelowMinScore).toBeUndefined();
    expect(data.minScore).toBe(0.7);
    expect(data.belowMinScore).toMatchObject({ results: 3, searches: ['DE legislation'] });
    expect(data.belowMinScore.note).toMatch(/^3 of 5 results are closest matches below minScore 0\.7 .*listed after every hit that reached it\. Do not treat them as sources/);
    expect(data.incomplete).toBeUndefined(); // every search ran
  });

  it('nothing reached the floor anywhere: every result is marked and the note says nothing relevant was found', async () => {
    const { data } = await call('lex_research', { query: 'qwzx blorft vreeb snargle' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, hint: 'Best-effort results', results: [legis(1, { score: 0.45 }), legis(2, { score: 0.53 })] } }
      : { body: { success: true, hint: 'Best-effort results', results: [euCase(0.5)] } }));
    expect(data.results.map((h: any) => [h.kind, h.score])).toEqual([['legislation', 0.53], ['case_law', 0.5], ['legislation', 0.45]]);
    for (const h of data.results) expect(h.belowMinScore).toBe(true);
    expect(data.belowMinScore).toMatchObject({ results: 3, searches: ['EU legislation', 'EU case_law'] });
    expect(data.belowMinScore.note).toMatch(/^No search found a hit with a score of at least minScore 0\.7\. Every result is a closest match below it/);
  });

  it('nothing reached the floor but a search did not run: the note does not say nothing relevant exists', async () => {
    const { data } = await call('lex_research', { query: 'qwzx blorft' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, hint: 'Best-effort results', results: [legis(1, { score: 0.5 })] } }
      : rateLimited()));
    expect(data.incomplete).toBe(true);
    expect(data.belowMinScore.note).toMatch(/^No search that ran found a hit .*some searches did not run/);
    expect(data.belowMinScore.note).not.toMatch(/Say that nothing relevant was found/);
  });

  it('a hit without a score is marked below the floor and ranked after every scored match', async () => {
    const { data } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1, { score: null }), legis(2, { score: 0.8 })] } }
      : { body: { success: true, results: [euCase(0.69)] } }));
    expect(data.results.map((h: any) => [h.kind, h.belowMinScore === true])).toEqual([
      ['legislation', false], ['case_law', true], ['legislation', true],
    ]);
  });

  it('the floor follows min_score; min_score 0 marks nothing', async () => {
    const reply = (c: Call) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1, { score: 0.55 }), legis(2, { score: 0.4 })] } }
      : { body: { success: true, results: [euCase(0.45)] } });
    const half = await call('lex_research', { query: 'right to erasure', min_score: 0.5 }, reply);
    expect(half.data.minScore).toBe(0.5);
    expect(half.data.results.map((h: any) => [h.score, h.belowMinScore])).toEqual([[0.55, undefined], [0.45, true], [0.4, true]]);
    expect(half.data.belowMinScore).toMatchObject({ results: 2, searches: ['EU legislation', 'EU case_law'] });
    const zero = await call('lex_research', { query: 'right to erasure', min_score: 0 }, reply);
    expect(zero.data.minScore).toBe(0);
    expect(zero.data.belowMinScore).toBeUndefined();
    for (const h of zero.data.results) expect('belowMinScore' in h).toBe(false);
  });

  it('scores are in descending order within each group even when a search returns them unsorted', async () => {
    const { data } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1, { score: 0.62 }), legis(2, { score: 0.69 }), legis(3, { score: 0.64 })] } }
      : { body: { success: true, hyde: true, results: [euCase(0.74), euCase(0.91), euCase(0.8)] } }));
    expect(data.results.map((h: any) => [h.score, h.belowMinScore === true])).toEqual([
      [0.91, false], [0.8, false], [0.74, false], [0.69, true], [0.64, true], [0.62, true],
    ]);
  });

  it('the size budget leaves out below-floor hits before any hit that reached the floor', async () => {
    const big = (n: number, score: number) => legis(n, { score, text: 'T'.repeat(450), snippet: 'S'.repeat(450), law_title: 'L'.repeat(400) });
    const { data } = await call('lex_research', { query: 'right to erasure', jurisdictions: ['eu', 'at', 'de', 'nl', 'es', 'cz', 'si', 'pl'], limit: 20 }, (c) => {
      if (isCoverageCall(c)) return { body: coverage(['AT', 'DE', 'NL', 'ES', 'CZ', 'SI', 'PL'].map((x) => [x, true] as [string, boolean])) };
      const eu = codeOf(c) === 'eu';
      return { body: { success: true, results: Array.from({ length: 20 }, (_, i) => big(i, eu ? 0.9 - i / 1000 : 0.6 - i / 1000)) } };
    });
    expect(data.omitted).toBeDefined();
    expect(data.results.slice(0, 40).every((h: any) => h.jurisdiction === 'EU' && !h.belowMinScore)).toBe(true);
    expect(data.results.slice(40).every((h: any) => h.belowMinScore === true)).toBe(true);
    expect(data.belowMinScore.results).toBe(data.results.length - 40);
  });

  it('an API without the in-force fields: every EU legislation hit is unknown', async () => {
    const { data } = await call('lex_research', { query: 'right to erasure', kinds: ['legislation'] }, () => ({ body: { success: true, results: [legis(1), legis(2)] } }));
    expect(data.results.map((h: any) => h.inForce)).toEqual(['unknown', 'unknown']);
    expect(data.scoreNote).toBeUndefined();
  });

  it('national: only live countries are searched, hits keep attribution and the allowance is reported', async () => {
    const { data, calls, paths } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['EU', 'at', 'fr', 'xx'], kinds: ['legislation'], limit: 3, min_score: 0.5, language: 'de' }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true], ['FR', false]]) };
      return codeOf(c) === 'at'
        ? { body: { success: true, jurisdiction: 'AT', results: [natLegis('AT', 0.95), natLegis('AT', 0.6, { in_force: null })] }, headers: allowance }
        : { body: { success: true, results: [legis(1)] } };
    });
    expect(paths[0]).toBe('/national/coverage');
    expect(paths.slice(1).sort()).toEqual(['/at/legislation/semantic', '/legislation/semantic']); // nothing sent for FR or XX
    const at = calls.find((c) => codeOf(c) === 'at')!;
    expect(at.body).toEqual({ query: 'Datenschutz', limit: 3, min_score: 0.5 }); // the country's own language
    expect(calls.find((c) => c.url.pathname === '/api/v1/legislation/semantic')!.body).toEqual({ query: 'Datenschutz', limit: 3, min_score: 0.5, language: 'de' });
    expect(data.results[0]).toMatchObject({ jurisdiction: 'AT', kind: 'legislation', documentId: 'AT-NOR-1', inForce: true, valid_from: '2018-05-25', attribution: ATTRIBUTION });
    expect(data.results[0].in_force).toBeUndefined();
    expect(data.results[2]).toMatchObject({ jurisdiction: 'AT', inForce: 'unknown', attribution: ATTRIBUTION });
    expect(data.sources).toEqual([
      { jurisdiction: 'EU', kind: 'legislation', call: 'lex_semantic_legislation', status: 'ok', hits: 1 },
      { jurisdiction: 'AT', kind: 'legislation', call: 'lex_national_semantic_legislation', status: 'ok', hits: 2 },
      { jurisdiction: 'FR', kind: 'legislation', call: 'lex_national_semantic_legislation', status: 'not_run', reason: 'not_live', error: 'FR is listed by lex_national_coverage but not live' },
      { jurisdiction: 'XX', kind: 'legislation', call: 'lex_national_semantic_legislation', status: 'not_run', reason: 'not_listed', error: 'lex_national_coverage lists no country XX' },
    ]);
    expect(data.incomplete).toBe(true);
    expect(data.searches).toEqual({ requested: 4, ok: 2 });
    expect(data.allowance).toEqual({ limit: 30, remaining: 27, resetsAt: '2026-12-01T00:00:00.000Z' });
  });

  it('national case law and legislation of one country', async () => {
    const { data } = await call('lex_research', { query: 'Schadenersatz', jurisdictions: ['at'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true]]) };
      return kindOf(c) === 'legislation'
        ? { body: { success: true, results: [natLegis('AT', 0.8)] } }
        : { body: { success: true, results: [natCase('AT', 0.82)], partial: true, partialReason: 'SEARCH_INCOMPLETE', hint: 'Narrow the query.' } };
    });
    expect(data.results[0]).toMatchObject({ jurisdiction: 'AT', kind: 'case_law', documentId: 'AT-JUD-1', court: 'OGH', attribution: ATTRIBUTION });
    expect(data.results[0].inForce).toBeUndefined();
    expect(data.sources[1]).toEqual({
      jurisdiction: 'AT', kind: 'case_law', call: 'lex_national_semantic_case_law', status: 'ok', hits: 1,
      hint: 'Narrow the query.', partial: true, partialReason: 'SEARCH_INCOMPLETE',
    });
  });

  it('a plan gate on national law leaves the EU results in place', async () => {
    const { data, result } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at'], kinds: ['legislation'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true]]) };
      return codeOf(c) === 'at' ? tierForbidden() : { body: { success: true, results: [legis(1)] } };
    });
    expect(result.isError).toBeFalsy();
    expect(data.results).toHaveLength(1);
    expect(data.sources[1]).toEqual({
      jurisdiction: 'AT', kind: 'legislation', call: 'lex_national_semantic_legislation', status: 'failed',
      reason: 'plan', error: 'LexAPI error 403 (TIER_FORBIDDEN): National-law access is not included in your plan',
    });
    expect(data.incomplete).toBe(true);
    expect(data.stopped).toMatchObject({ reason: 'plan', scope: 'national searches' });
  });

  it('a payment past due: reported as payment_past_due, and no further search is started', async () => {
    // EU only: both searches are under way at once, both are refused.
    const eu = await call('lex_research', { query: 'right to erasure' }, () => pastDue());
    expect(eu.calls).toHaveLength(2);
    expect(eu.data.sources.map((s: any) => [s.status, s.reason, s.error])).toEqual([['failed', 'payment_past_due', PAST_DUE_TEXT], ['failed', 'payment_past_due', PAST_DUE_TEXT]]);
    expect(eu.data.stopped).toEqual({ reason: 'payment_past_due', detail: PAST_DUE_TEXT });
    expect(eu.data.results).toEqual([]);
    expect(eu.text).not.toMatch(NOT_PAST_DUE_WORDS);

    // With countries: the coverage call is refused, and nothing else is sent.
    const all = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at', 'de'] }, () => pastDue());
    expect(all.paths).toEqual(['/national/coverage']);
    expect(all.data.coverage).toMatchObject({ reason: 'payment_past_due', error: PAST_DUE_TEXT });
    expect(all.data.sources).toHaveLength(6);
    for (const s of all.data.sources) {
      expect(s).toMatchObject({ status: 'not_run', reason: 'payment_past_due', error: 'not run: an earlier call of this tool call ended with payment_past_due' });
    }
    expect(all.data.stopped).toEqual({ reason: 'payment_past_due', detail: PAST_DUE_TEXT });
    expect(all.text).not.toMatch(NOT_PAST_DUE_WORDS);

    // Refused on the searches, national ones included: not a stop of the national searches only.
    const many = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at', 'de', 'nl', 'es', 'cz', 'si', 'pl'] }, (c) => (
      c.url.pathname.endsWith('/national/coverage')
        ? { body: coverage([['AT', true], ['DE', true], ['NL', true], ['ES', true], ['CZ', true], ['SI', true], ['PL', true]]) }
        : pastDue()
    ));
    expect(many.calls.length).toBeLessThanOrEqual(4); // coverage, and the searches already under way
    expect(many.data.sources).toHaveLength(16);
    expect(many.data.sources.every((s: any) => s.status !== 'ok' && s.reason === 'payment_past_due')).toBe(true);
    expect(many.data.sources.filter((s: any) => s.status === 'not_run').length).toBeGreaterThanOrEqual(13);
    expect(many.data.stopped).toEqual({ reason: 'payment_past_due', detail: PAST_DUE_TEXT });
    expect(many.text).not.toMatch(NOT_PAST_DUE_WORDS);
  });

  it('a plan refusal stops the remaining national searches', async () => {
    const { data, calls } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at', 'de', 'nl', 'es', 'cz', 'si', 'pl'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true], ['DE', true], ['NL', true], ['ES', true], ['CZ', true], ['SI', true], ['PL', true]]) };
      return codeOf(c) === 'eu' ? { body: { success: true, results: [legis(1)] } } : tierForbidden();
    });
    const national = data.sources.filter((s: any) => s.jurisdiction !== 'EU');
    expect(national).toHaveLength(14);
    expect(national.every((s: any) => s.status !== 'ok' && s.reason === 'plan')).toBe(true);
    expect(national.filter((s: any) => s.status === 'not_run').length).toBeGreaterThanOrEqual(11);
    // Fourteen national searches were asked for; only those already under way were sent.
    expect(calls.filter((c) => codeOf(c) !== 'eu' && !c.url.pathname.endsWith('/coverage')).length).toBeLessThanOrEqual(3);
    expect(data.sources.filter((s: any) => s.jurisdiction === 'EU').every((s: any) => s.status === 'ok')).toBe(true);
    expect(data.stopped).toMatchObject({ reason: 'plan', scope: 'national searches' });
  });

  it('a national hit without its own attribution takes the response\'s; a national decision keeps the inForce the API sent', async () => {
    const { data } = await call('lex_research', { query: 'Schadenersatz', jurisdictions: ['at'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true]]) };
      const bare = { ...natLegis('AT', 0.8), attribution: undefined };
      const bareCase = { ...natCase('AT', 0.7), attribution: null };
      return kindOf(c) === 'legislation'
        ? { body: { success: true, attribution: 'Source: RIS (response level).', results: [bare, natLegis('AT', 0.6)] } }
        : { body: { success: true, attribution: 'Source: RIS (response level).', results: [{ ...bareCase, validTo: '2020-01-01', inForce: false }, natCase('AT', 0.5)] } };
    });
    expect(data.results.map((h: any) => h.attribution)).toEqual(['Source: RIS (response level).', 'Source: RIS (response level).', ATTRIBUTION, ATTRIBUTION]);
    expect(data.results[1]).toMatchObject({ kind: 'case_law', inForce: false, validTo: '2020-01-01' });
    expect('inForce' in data.results[3]).toBe(false);
    expect(data.inForceNote).toMatch(/On a national hit it comes from the validity recorded in the national index for the matched text/);
    expect(data.inForceNote).not.toMatch(/for the act/);
    expect(byName.lex_research.description).toMatch(/a national decision carries inForce: false once its recorded end of validity has passed/);
  });

  it('the national allowance runs out: no further national search, EU unaffected', async () => {
    const { data, calls } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['at', 'de', 'nl', 'eu'], kinds: ['legislation'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true], ['DE', true], ['NL', true]]) };
      return codeOf(c) === 'eu' ? { body: { success: true, results: [legis(1)] } } : allowanceExhausted();
    });
    const national = data.sources.filter((s: any) => s.jurisdiction !== 'EU');
    expect(national.every((s: any) => s.status !== 'ok' && s.reason === 'national_allowance_exhausted')).toBe(true);
    expect(data.sources.find((s: any) => s.jurisdiction === 'EU')).toMatchObject({ status: 'ok', hits: 1 });
    expect(data.stopped).toMatchObject({ reason: 'national_allowance_exhausted', scope: 'national searches' });
    expect(data.stopped.detail).toMatch(/monthly allowance of national-law calls/);
    expect(calls.filter((c) => codeOf(c) !== 'eu' && !c.url.pathname.endsWith('/coverage')).length).toBeLessThanOrEqual(3);
  });

  it('credits run out midway: what was found is returned and nothing more is started', async () => {
    let served = 0;
    const { data, calls, result } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at', 'de', 'nl', 'es'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true], ['DE', true], ['NL', true], ['ES', true]]) };
      return served++ === 0 ? { body: { success: true, results: [legis(1)] } } : exhausted();
    });
    expect(result.isError).toBeFalsy();
    expect(data.results).toHaveLength(1);
    expect(data.searches).toEqual({ requested: 10, ok: 1 });
    expect(data.stopped.reason).toBe('credits_exhausted');
    expect(data.stopped.detail).toMatch(/LexAPI error 402/);
    // Ten searches were asked for; only those already under way got a request.
    expect(calls.length - 1).toBeLessThanOrEqual(4);
    const notRun = data.sources.filter((s: any) => s.status === 'not_run');
    expect(notRun.length).toBeGreaterThanOrEqual(6);
    expect(notRun.every((s: any) => s.reason === 'credits_exhausted' && /^not run/.test(s.error))).toBe(true);
    expect(data.sources.filter((s: any) => s.status === 'failed').every((s: any) => s.reason === 'credits_exhausted')).toBe(true);
  });

  it('a rate limit stops the remaining searches and gives the wait', async () => {
    const { data } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['eu', 'at', 'de', 'nl'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true], ['DE', true], ['NL', true]]) };
      return rateLimited();
    });
    expect(data.results).toEqual([]);
    expect(data.searches.ok).toBe(0);
    expect(data.stopped.reason).toBe('rate_limited');
    expect(data.sources.find((s: any) => s.status === 'failed')).toMatchObject({ reason: 'rate_limited', retryAfterSeconds: 30 });
    expect(data.sources.some((s: any) => s.status === 'not_run')).toBe(true);
  });

  it('a country without semantic search, an unavailable index and a failed coverage call are each reported', async () => {
    const { data } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['at', 'cz'], kinds: ['legislation'] }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { status: 500, body: { success: false, error: { code: 'INTERNAL', message: 'coverage failed' } } };
      return codeOf(c) === 'cz'
        ? { status: 409, body: { success: false, code: 'NATIONAL_SEMANTIC_NOT_ENABLED', error: 'Semantic search is not enabled for CZ', jurisdiction: 'CZ' } }
        : { status: 422, body: { success: false, code: 'NATIONAL_SEMANTIC_FILTER_UNREACHABLE', error: 'The index cannot search this slice', jurisdiction: 'AT' } };
    });
    expect(data.coverage).toMatchObject({ call: 'lex_national_coverage', reason: 'upstream_error' });
    expect(data.sources[0]).toMatchObject({ jurisdiction: 'AT', status: 'failed', reason: 'search_incomplete' });
    expect(data.sources[1]).toMatchObject({ jurisdiction: 'CZ', status: 'failed', reason: 'semantic_not_enabled' });
    expect(data.results).toEqual([]);
    expect(data.incomplete).toBe(true);
  });

  it('an unreadable or empty 200 is a failed search, not "ok, 0 hits"', async () => {
    const replies: Reply[] = [
      { raw: '' }, { raw: '<html>OK</html>', headers: { 'content-type': 'text/html' } }, { body: { success: true } },
      { body: { success: false, results: [] } }, { body: { results: {} } }, { body: [] },
    ];
    for (const reply of replies) {
      const { data } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation' ? reply : { body: { success: true, results: [euCase(0.8)] } }));
      expect(data.sources[0]).toEqual({
        jurisdiction: 'EU', kind: 'legislation', call: 'lex_semantic_legislation', status: 'failed',
        reason: 'unreadable_response', error: 'the answer was not readable: it carried no results list',
      });
      expect(data.sources[1]).toMatchObject({ status: 'ok', hits: 1 });
      expect(data.searches).toEqual({ requested: 2, ok: 1 });
      expect(data.incomplete).toBe(true);
    }
    const empty = await call('lex_research', { query: 'right to erasure', kinds: ['legislation'] }, () => ({ body: { success: true, results: [] } }));
    expect(empty.data.sources[0]).toMatchObject({ status: 'ok', hits: 0 });
  });

  it('a full text an answer carries is bounded like the snippet', async () => {
    const { data, text } = await call('lex_research', { query: 'right to erasure' }, (c) => (kindOf(c) === 'legislation'
      ? { body: { success: true, results: [legis(1, { text: 'T'.repeat(200_000) })] } }
      : { body: { success: true, results: [{ ...euCase(0.8), text: 'J'.repeat(200_000) }] } }));
    expect(data.results).toHaveLength(2);
    for (const h of data.results) expect(h.text.length).toBeLessThanOrEqual(500);
    for (const h of data.results) expect(h.textTruncated).toBe(true);
    const short = await call('lex_research', { query: 'right to erasure', kinds: ['legislation'] }, () => ({ body: { success: true, results: [legis(1, { text: 'A short article.' })] } }));
    expect(short.data.results[0]).toMatchObject({ text: 'A short article.' });
    expect('textTruncated' in short.data.results[0]).toBe(false);
    expect(text.length).toBeLessThan(5_000);
  });

  it('rows that are not objects do not become hits', async () => {
    const { data } = await call('lex_research', { query: 'right to erasure', kinds: ['legislation'] }, () => ({ body: { success: true, results: [null, 'x', 7, [], legis(1)] } }));
    expect(data.results).toHaveLength(1);
    expect(data.results[0].law_id).toBe('32016R0679');
    expect(data.sources[0]).toMatchObject({ status: 'ok', hits: 1, unreadableRows: 4 });
  });

  it('a coverage answer of an unexpected shape is a coverage failure, not "no such country"', async () => {
    for (const cov of [{ raw: '' }, { body: { success: true } }, { body: { jurisdictions: 'AT' } }] as Reply[]) {
      const { data, paths } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['at'], kinds: ['legislation'] }, (c) => (
        c.url.pathname.endsWith('/national/coverage') ? cov : { body: { success: true, results: [natLegis('AT', 0.8)] } }
      ));
      expect(data.coverage).toMatchObject({ call: 'lex_national_coverage', reason: 'unreadable_response' });
      expect(paths).toEqual(['/national/coverage', '/at/legislation/semantic']);
      expect(data.sources[0]).toMatchObject({ jurisdiction: 'AT', status: 'ok', hits: 1 });
    }
  });

  it('a search that was not started for lack of time is reported as not run', async () => {
    const start = Date.now();
    let now = start;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { data, calls } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['at'] }, () => {
      now = start + 54_000; // the coverage answer arrives with one second of the deadline left
      return { body: coverage([['AT', true]]) };
    });
    expect(calls).toHaveLength(1);
    expect(data.results).toEqual([]);
    expect(data.sources.map((s: any) => [s.status, s.reason])).toEqual([['not_run', 'timeout'], ['not_run', 'timeout']]);
    expect(data.sources[0].error).toBe('not run: the time available to this tool call was used up');
    expect(data.incomplete).toBe(true);
  });

  it('a very large merged list is cut at the lowest scores, and says so', async () => {
    const long = 'A'.repeat(4000);
    const { data, text } = await call('lex_research', { query: 'Datenschutz', jurisdictions: ['at'], kinds: ['legislation'], limit: 20 }, (c) => {
      if (c.url.pathname.endsWith('/national/coverage')) return { body: coverage([['AT', true]]) };
      return { body: { success: true, results: Array.from({ length: 20 }, (_, i) => natLegis('AT', 0.9 - i / 100, { attribution: long })) } };
    });
    expect(data.sources[0].hits).toBe(20);
    expect(data.results.length).toBeLessThan(20);
    expect(data.omitted).toMatch(/lower-scored hits left out/);
    expect(data.results[0].score).toBe(0.9);
    expect(text.length).toBeLessThan(70_000);
  });

  it('a bad key ends the call', async () => {
    const { result, text } = await call('lex_research', { query: 'right to erasure' }, () => ({ status: 401, body: { error: 'Invalid API key' } }));
    expect(result.isError).toBe(true);
    expect(text).toMatch(/LexAPI error 401/);
  });
});

describe('a redirect that is not followed', () => {
  const elsewhere = (): Reply => ({ status: 302, headers: { location: 'https://other.example.test/api/v1/x' } });
  const TEXT = 'Redirect not followed: the API answered with a redirect to another host (https://other.example.test), which is not followed';

  it('lex_research: reported as upstream_error with the redirect text, and the remaining searches are not started', async () => {
    // The two EU searches start together; each is answered with the redirect.
    const eu = await call('lex_research', { query: 'data protection', jurisdictions: ['eu'] }, elsewhere);
    expect(eu.data.sources.map((s: any) => [s.status, s.reason, s.error])).toEqual([['failed', 'upstream_error', TEXT], ['failed', 'upstream_error', TEXT]]);
    expect(JSON.stringify(eu.data)).not.toMatch(/could not be reached/);

    // With countries, the coverage call comes first: after it nothing else is sent.
    const { data, calls } = await call('lex_research', { query: 'data protection', jurisdictions: ['eu', 'at', 'de', 'nl'] }, elsewhere);
    expect(calls).toHaveLength(1);
    expect(data.coverage).toMatchObject({ call: 'lex_national_coverage', reason: 'upstream_error', error: TEXT });
    expect(data.sources).toHaveLength(8);
    for (const s of data.sources) {
      expect(s).toMatchObject({ status: 'not_run', reason: 'upstream_error', error: 'not run: an earlier call of this tool call was answered with a redirect that is not followed' });
    }
    expect(data.incomplete).toBe(true);
  });

  it('lex_check_citation and lex_act_history make one call and no more', async () => {
    const check = await call('lex_check_citation', { identifier: '32016R0679', article: '17' }, elsewhere);
    expect(check.calls).toHaveLength(1);
    expect(check.text).toContain('redirect to another host (https://other.example.test)');
    expect(check.text).not.toMatch(/could not be reached|Could not reach|and retry/);
    const history = await call('lex_act_history', { celexNumber: '32006R1907', dates: 3 }, elsewhere);
    expect(history.calls).toHaveLength(1);
    expect(history.result.isError).toBe(true);
    expect(history.text).toMatch(/^Redirect not followed: /);
  });
});
