// `wording: "current"` on the document tools, and consolidationStatus on
// documents, metadata and search rows (LexAPI API 3.5.0).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runTool, SERVER_INSTRUCTIONS } from '../src/server.js';
import { tools } from '../src/tools.js';
import { clientWith, fakeDocument, parseText, type Call } from './helpers.js';

const BASE = '32024R1689';
const VERSION = '02024R1689-20260727';
const latestConsolidated = { celex: VERSION, date: '2026-07-27', source: 'cellar' };
const status = { consolidationStatus: 'newer_version_exists', consolidationCheckedAt: '2026-12-22T09:12:00.000Z', latestConsolidated };
const resolved = {
  celexRequested: BASE, asOf: '2026-12-22', asOfResolved: true,
  asOfVersion: { celex: VERSION, kind: 'consolidated', date: '2026-07-27', checkedAt: '2026-12-22T09:12:00.000Z' },
  consolidated: true, consolidatedAsOf: '2026-07-27', baseCelex: BASE, consolidatedNote: 'The act as amended …', partsNotInVersion: ['recitals'],
  consolidationStatus: 'no_newer_version', consolidationCheckedAt: '2026-12-22T09:12:00.000Z',
};
const unresolved = (asOfReason: string) => ({
  ...fakeDocument(), celex: BASE, celexRequested: BASE, asOf: '2026-12-22', asOfResolved: false, asOfReason, content: null,
  textAvailability: { available: false, reason: 'version_unresolved', retryable: false, availableLanguages: null }, ...status,
});

async function call(name: string, args: Record<string, unknown>, body: unknown, headers?: Record<string, string>) {
  const { client, calls } = clientWith((_c: Call) => ({ body, headers }));
  const tool = tools.find((t) => t.name === name)!;
  const res = await runTool(tool, z.object(tool.inputSchema).parse(args), client);
  return { calls, data: parseText(res) as any };
}
const doc = (document: unknown) => ({ success: true, extractedCelex: BASE, document });

describe('wording', () => {
  it.each([
    ['lex_get_document', { celexNumber: BASE }],
    ['lex_get_document_by_url', { url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${BASE}` }],
  ])('%s sends it only when given, and passes on which version was read', async (name, args) => {
    const plain = await call(name, args, doc(fakeDocument()));
    expect(plain.calls[0].body).not.toHaveProperty('wording');
    expect(plain.data).not.toHaveProperty('asOfResolved');
    const { calls, data } = await call(name, { ...args, wording: 'current' }, doc(fakeDocument(2, 50, { celex: VERSION, ...resolved })));
    expect(calls[0].body).toMatchObject({ wording: 'current' });
    expect(data).toMatchObject({
      celex: VERSION, celexRequested: BASE, asOf: '2026-12-22', asOfResolved: true, asOfVersion: resolved.asOfVersion,
      partsNotInVersion: ['recitals'], consolidated: true, baseCelex: BASE, consolidationStatus: 'no_newer_version',
    });
    expect(data).not.toHaveProperty('asOfCaveat');
  });

  it('batch: one wording for all documents, each with its own answer', async () => {
    const { calls, data } = await call('lex_get_documents_batch', { celexNumbers: [BASE, '62012CJ0131'], wording: 'current' }, {
      success: true, documents: [unresolved('amendment_not_consolidated'), fakeDocument(1, 10, { celex: '62012CJ0131' })], errors: [],
    });
    expect(calls[0].body).toMatchObject({ celexNumbers: [BASE, '62012CJ0131'], wording: 'current' });
    expect(data.documents[0]).toMatchObject({ content: null, asOfResolved: false, asOfReason: 'amendment_not_consolidated', latestConsolidated });
    expect(data.documents[0].asOfCaveat.meaning).toMatch(/An act amending this act may have applied/);
    expect(data.documents[1]).not.toHaveProperty('wordingNote'); // case law is never consolidated: nothing to say
  });

  it('other values are refused before a call is made', () => {
    for (const name of ['lex_get_document', 'lex_get_documents_batch', 'lex_get_document_by_url']) {
      const schema = tools.find((t) => t.name === name)!.inputSchema.wording as z.ZodType;
      expect(schema, name).toBeDefined();
      expect([undefined, 'exact', 'current'].every((v) => schema.safeParse(v).success)).toBe(true);
      expect(['Current', 'latest', true, null].some((v) => schema.safeParse(v).success)).toBe(false);
    }
  });

  it('not established: no text, the reason, what follows, and the newest listed version', async () => {
    const { data } = await call('lex_get_document', { celexNumber: BASE, wording: 'current' }, doc(unresolved('amendment_not_consolidated')));
    expect(data).toMatchObject({ content: null, asOfResolved: false, asOfReason: 'amendment_not_consolidated', latestConsolidated });
    expect(data.textAvailability.reason).toBe('version_unresolved');
    expect(data.asOfCaveat).toMatchObject({ group: 'unavailable' });
    expect(data.asOfCaveat.note).toMatch(/not established as the current wording/);
    expect(data.asOfCaveat.note).toMatch(/is the newest version known/); // it can be one the Publications Office does not list
    const later = await call('lex_get_document', { celexNumber: BASE, wording: 'current' }, doc(unresolved('version_lookup_cap')));
    expect(later.data.asOfCaveat.group).toBe('retryable');
  });

  const repealNotice = { celex: '02001R0044-20150110', date: '2015-01-10', repealedBy: ['32012R1215'], previousVersion: { celex: '02001R0044-20150109', date: '2015-01-09' } };
  it('a repealed act: the last wording, and the notice that is its newest version', async () => {
    const { data } = await call('lex_get_document', { celexNumber: '32001R0044', wording: 'current' }, doc(fakeDocument(2, 50, {
      ...resolved, celex: '02001R0044-20150109', inForce: false, notInForceReason: 'no_longer_in_force', repealNotice,
    })));
    expect(data).toMatchObject({ celex: '02001R0044-20150109', asOfResolved: true, inForce: false, repealNotice });
    const exact = await call('lex_get_document', { celexNumber: '32001R0044' }, doc(fakeDocument(2, 50, { celex: '32001R0044', ...status, repealNotice })));
    expect(exact.data).toMatchObject({ consolidationStatus: 'newer_version_exists', repealNotice });
  });

  it('reasons with a sentence of their own: passed on, retryable only when the API says so', async () => {
    const ask = async (reason: string, retryable: boolean) => (await call('lex_get_document', { celexNumber: BASE, wording: 'current' }, doc({
      ...unresolved(reason), asOfNote: 'What is known.', repealNotice, textAvailability: { available: false, reason: 'version_unresolved', retryable },
    }))).data;
    expect(await ask('version_not_listed', false)).toMatchObject({ asOfNote: 'What is known.', asOfCaveat: { group: 'unavailable', meaning: expect.stringMatching(/newer version than the Publications Office lists/) } });
    expect(await ask('repealed_wording_not_established', false)).toMatchObject({ repealNotice, asOfCaveat: { group: 'unavailable', meaning: expect.stringMatching(/repeal notice/) } });
    expect((await ask('repealed_wording_not_established', true)).asOfCaveat).toMatchObject({ group: 'retryable', guidance: expect.stringMatching(/calling again/) });
  });

  it('an article the current version does not have', async () => {
    const { data } = await call('lex_get_document', { celexNumber: BASE, wording: 'current', articleId: '999' }, doc({
      ...fakeDocument(0, 0, { celex: VERSION, ...resolved, asOfResolved: false, asOfReason: 'article_not_in_version' }), content: { articles: [] },
    }));
    expect(data).toMatchObject({ asOfResolved: false, asOfReason: 'article_not_in_version', asOfVersion: { celex: VERSION }, asOfCaveat: { meaning: expect.stringMatching(/has no such article/) } });
    expect(data.note).toBe('No article is returned for articleId "999": see asOfCaveat. With the same wording and without articleId, view "outline" lists the article ids of this version.');
  });

  it('batch: the document without the article says so, the others do not', async () => {
    const none = { ...fakeDocument(0, 0, { celex: '32002L0058' }), content: { articles: [] } };
    const exact = await call('lex_get_documents_batch', { celexNumbers: [BASE, '32002L0058'], articleId: '2' }, { success: true, documents: [fakeDocument(1, 10), none], errors: [] });
    expect(exact.data.documents[0]).not.toHaveProperty('note');
    expect(exact.data.documents[1].note).toMatch(/^No article matched articleId "2"\. The outline .* is returned without articleId\.$/);
    const current = await call('lex_get_documents_batch', { celexNumbers: ['32002L0058'], articleId: '2', wording: 'current' }, { success: true, documents: [{ ...none, ...resolved, asOfResolved: false, asOfReason: 'article_not_in_version' }], errors: [] });
    expect(current.data.documents[0].note).toMatch(/^No article is returned for articleId "2": see asOfCaveat\. .*view "outline" lists the article ids/);
  });

  it('articleId with an include that leaves the articles out: that is the reason given, not a missing article', async () => {
    const document = { ...fakeDocument(), content: {} };
    for (const include of [['metadata'], ['recitals']]) {
      const { data } = await call('lex_get_document', { celexNumber: BASE, articleId: '1', include }, doc(document));
      expect(data.note, String(include)).toBe('The article is not returned: include lacks "articles".');
      const batch = await call('lex_get_documents_batch', { celexNumbers: [BASE], articleId: '1', include }, { success: true, documents: [document], errors: [] });
      expect(batch.data.documents[0].note, String(include)).toBe('The article is not returned: include lacks "articles".');
    }
  });

  // With articleId or include the API leaves `content` out when there is no text.
  it('no text for an article: content is null, and nothing says that the article was not matched', async () => {
    const without = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'content'));
    const notEstablished = without(unresolved('amendment_not_consolidated'));
    const noText = without({ ...fakeDocument(), celex: '31958R0003', textAvailability: { available: false, reason: 'no_machine_readable_rendition', retryable: false } });
    for (const [document, wording] of [[notEstablished, 'current'], [noText, undefined]] as const) {
      for (const [name, args] of [['lex_get_document', { celexNumber: BASE }], ['lex_get_document_by_url', { url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${BASE}` }]] as const) {
        const { data } = await call(name, { ...args, wording, articleId: 'art_101' }, doc(document));
        expect(data, name).toMatchObject({ content: null, textAvailability: { available: false } });
        expect(data, name).not.toHaveProperty('note');
      }
      const batch = await call('lex_get_documents_batch', { celexNumbers: [BASE], wording, articleId: 'art_101' }, { success: true, documents: [document], errors: [] });
      expect(batch.data.documents[0]).toMatchObject({ content: null, textAvailability: { available: false } });
      expect(batch.data.documents[0]).not.toHaveProperty('note');
    }
    expect((await call('lex_get_document', { celexNumber: BASE, wording: 'current', articleId: 'art_101' }, doc(notEstablished))).data.asOfCaveat.meaning).toMatch(/An act amending this act may have applied/);
  });

  it('the sentence about the article stands before the note on the text returned, and does not replace it', async () => {
    const recitals = Array.from({ length: 40 }, (_, i) => ({ id: `rct_${i + 1}`, number: String(i + 1), content: 'x'.repeat(300) }));
    const sentences: [Record<string, unknown>, Record<string, unknown>, string][] = [
      [{ include: ['recitals'] }, {}, 'The article is not returned: include lacks "articles".'],
      [{ include: ['recitals', 'articles'] }, {}, 'No article matched articleId "999".'],
      [{ include: ['recitals', 'articles'], wording: 'current' }, { ...resolved, asOfResolved: false, asOfReason: 'article_not_in_version' }, 'No article is returned for articleId "999": see asOfCaveat.'],
    ];
    for (const [sel, extra, sentence] of sentences) {
      const document = { ...fakeDocument(), ...extra, content: { recitals } };
      const args = { ...sel, articleId: '999', maxChars: 4000 };
      const url = `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${BASE}`;
      const notes = [
        (await call('lex_get_document', { celexNumber: BASE, ...args }, doc(document))).data.note,
        (await call('lex_get_document_by_url', { url, ...args }, doc(document))).data.note,
        (await call('lex_get_documents_batch', { celexNumbers: [BASE], ...args }, { success: true, documents: [document], errors: [] })).data.documents[0].note,
      ];
      for (const note of notes) {
        expect(note.startsWith(sentence), note).toBe(true);
        expect(note).toMatch(/ Truncated at maxChars=4000: \d+ more items omitted .* offset=\d+\.$/);
      }
      expect((await call('lex_get_document', { celexNumber: BASE, ...args, offset: 50 }, doc(document))).data.note).toMatch(/ offset 50 is past the end \(40 items\)\.$/);
    }
    // What the outline or an offset says about a missing article is not true of the document.
    const none = { ...fakeDocument(), content: { articles: [] } };
    for (const more of [{ view: 'outline' }, { offset: 5 }]) {
      expect((await call('lex_get_document', { celexNumber: BASE, articleId: '999', ...more }, doc(none))).data.note).toMatch(/^No article matched articleId "999"\. The outline [^.]* is returned without articleId\.$/);
    }
  });

  it.each([
    ['part_not_resolvable', '5(3)', /whole article/, /^No article is returned for articleId "5\(3\)": see asOfCaveat\.$/],
    ['provision_ambiguous', '5', /More than one part/, /^No article is returned for articleId "5": see asOfCaveat\.$/],
    ['version_not_parsed', '5', /not split into identifiable parts/, /^No article is returned/],
  ])('%s: the article is not given, and why', async (reason, articleId, meaning, note) => {
    const { data } = await call('lex_get_document', { celexNumber: BASE, wording: 'current', articleId }, doc({
      ...fakeDocument(0, 0, { celex: VERSION, ...resolved, asOfResolved: false, asOfReason: reason }), content: { articles: [] },
    }));
    expect(data.asOfReason).toBe(reason);
    expect(data.asOfCaveat).toMatchObject({ group: 'unavailable', meaning: expect.stringMatching(meaning) });
    expect(data.note).toMatch(note);
  });

  it('inForce is always there: null when the API does not know it', async () => {
    const args = { celexNumber: BASE, wording: 'current' };
    const unknown = { ...resolved, inForce: null };
    expect((await call('lex_get_document', args, doc(fakeDocument(2, 50, { celex: VERSION, ...unknown })))).data.inForce).toBeNull();
    expect((await call('lex_get_document', args, doc({ ...unresolved('version_list_unavailable'), inForce: null }))).data).toMatchObject({ inForce: null, asOfCaveat: { meaning: expect.stringMatching(/lacks a version that is known/) } });
    const batch = await call('lex_get_documents_batch', { celexNumbers: [BASE], wording: 'current' }, { success: true, documents: [fakeDocument(2, 50, { celex: VERSION, ...unknown })], errors: [] });
    expect(batch.data.documents[0].inForce).toBeNull();
    expect((await call('lex_get_document', args, doc(fakeDocument(2, 50, { celex: VERSION, ...resolved, inForce: false, notInForceReason: 'no_longer_in_force' })))).data).toMatchObject({ inForce: false, notInForceReason: 'no_longer_in_force' });
    expect((await call('lex_get_document', { celexNumber: BASE }, doc(fakeDocument(2, 50, { inForce: null })))).data).not.toHaveProperty('inForce');
  });

  it('not applied: the answer says so, and names the API or the document as the cause only when the version tells which', async () => {
    const ask = async (celex: string, version?: string, wording = 'current') => (await call('lex_get_document', { celexNumber: celex, wording },
      doc(fakeDocument(2, 50, { celex })), version ? { 'X-LexAPI-Version': version } : {})).data;
    const sent = /This is the document of the CELEX sent; its text may have been amended since\.$/;
    for (const celex of [BASE, '12016E', '32003X1', '02024D01459-20240214']) {
      for (const older of ['3.4.0', '2.10.1']) expect((await ask(celex, older)).wordingNote, celex).toMatch(/was not applied: this LexAPI deployment \(API [\d.]+\) does not support it\./);
      for (const newer of ['3.5.0', '3.10.0', '4.0.0']) {
        const { wordingNote } = await ask(celex, newer);
        expect(wordingNote, celex).toMatch(/was not applied: LexAPI does not offer it for this document\./);
        expect(wordingNote).not.toMatch(/deployment|older/);
      }
      for (const none of [undefined, 'dev']) expect((await ask(celex, none)).wordingNote, celex).toMatch(/was not applied: the API is older than 3\.5\.0, or does not offer it for this document\./);
      expect((await ask(celex, '3.5.0')).wordingNote).toMatch(sent);
    }
    expect(await ask(BASE, '3.4.0', 'exact')).not.toHaveProperty('wordingNote');
    for (const celex of ['62012CJ0131', '32016R0679R(02)', '52020PC0825']) expect(await ask(celex, '3.5.0')).not.toHaveProperty('wordingNote');
  });

  it('not applied to one document of a batch, or of a link', async () => {
    const treaty = '02016M/TXT-20250315';
    const version = { 'X-LexAPI-Version': '3.5.0' };
    const { data } = await call('lex_get_documents_batch', { celexNumbers: [BASE, '12016E'], wording: 'current' }, {
      success: true, documents: [fakeDocument(1, 10, { celex: VERSION, ...resolved }), fakeDocument(1, 10, { celex: '12016E' })], errors: [],
    }, version);
    expect(data.documents[0]).not.toHaveProperty('wordingNote');
    expect(data.documents[1].wordingNote).toMatch(/does not offer it for this document/);
    const link = await call('lex_get_document_by_url', { url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${treaty}`, wording: 'current' }, doc(fakeDocument(1, 10, { celex: treaty })), version);
    expect(link.data.wordingNote).toMatch(/does not offer it for this document/);
  });

  it('an outline says that the calls it suggests need wording again', async () => {
    const large = (extra: Record<string, unknown>) => doc(fakeDocument(80, 3_000, { celex: VERSION, ...extra }));
    const current = await call('lex_get_document', { celexNumber: BASE, wording: 'current' }, large(resolved));
    expect(current.data.note).toMatch(/one article with articleId.*Keep wording "current" in these calls/);
    expect((await call('lex_get_document', { celexNumber: VERSION }, large({}))).data.note).not.toMatch(/wording/);
  });
});

describe('consolidationStatus', () => {
  it('on documents and metadata, as the API gives it', async () => {
    const d = await call('lex_get_document', { celexNumber: BASE }, doc(fakeDocument(1, 10, { celex: BASE, ...status })));
    expect(d.data).toMatchObject(status);
    const m = await call('lex_get_metadata', { celexNumber: BASE }, { success: true, metadata: { celexNumber: BASE, title: 'x', ...status } });
    expect(m.data).toMatchObject(status);
  });

  it('on search and recent rows; a row without it stays as it was', async () => {
    const newestConsolidated = { celex: '02024R0370-20240423', date: '2024-04-23', source: 'cellar', availableLanguages: ['et'] };
    const rows = [
      { celex: BASE, title: 'AI Act', ...status },
      { celex: '32024R0370', title: 'x', consolidationStatus: 'newer_version_exists', newestConsolidated },
      { celex: '32022D0500', title: 'y', consolidationStatus: 'unknown' },
      { celex: '62012CJ0131', title: 'z' },
    ];
    for (const [name, args] of [['lex_search', { query: 'x' }], ['lex_recent_documents', {}]] as const) {
      const { data } = await call(name, args, { success: true, results: rows });
      expect(data.results).toEqual(rows);
    }
  });

  it('in the workflow tools: a known status is not reported as "not_reported"', async () => {
    const run = async (extra: Record<string, unknown>) => {
      const reply = (c: Call) => (c.url.pathname.endsWith('/documents/metadata')
        ? { body: { success: true, metadata: { ...fakeDocument(), content: undefined, ...extra } } }
        : c.url.pathname.endsWith('/documentContent') ? { body: { success: true, document: { ...fakeDocument(), ...extra } } } : { body: { success: true, citedBy: [], total: 0 } });
      const out: any[] = [];
      for (const [name, args] of [['lex_check_citation', { identifier: '32016R0679' }], ['lex_act_history', { celexNumber: '32016R0679' }]] as const) {
        const { client } = clientWith(reply);
        const tool = tools.find((t) => t.name === name)!;
        out.push(parseText(await runTool(tool, z.object(tool.inputSchema).parse(args), client)));
      }
      return out;
    };
    const [check, history] = await run({ consolidationStatus: 'no_newer_version' });
    expect(check).toMatchObject({ consolidationStatus: 'no_newer_version' });
    expect(check).not.toHaveProperty('latestConsolidated');
    expect(history).toMatchObject({ consolidationStatus: 'no_newer_version' });
    expect(history).not.toHaveProperty('consolidatedVersions');
    for (const known of await run({ consolidationStatus: 'unknown' })) {
      expect(known.consolidationStatus).toBe('unknown');
      expect(known).not.toHaveProperty('latestConsolidated');
      expect(known).not.toHaveProperty('consolidatedVersions');
    }
    const [c2, h2] = await run({});
    expect(c2.latestConsolidated).toBe('not_reported'); // an API before 3.5.0
    expect(h2.consolidatedVersions).toBe('not_reported');
  });
});

describe('lex_check_citation with an article of an act that has a newer version', () => {
  const V = '02024R1689-20260727';
  const today = new Date().toISOString().slice(0, 10);
  const version = { celex: V, kind: 'consolidated', date: '2026-07-27' };
  const newer = { consolidationStatus: 'newer_version_exists', latestConsolidated };
  const ask = async (celex: string, article: string, extra: Record<string, unknown>, asOf: Record<string, unknown> | number = {}, date?: string) => {
    const { client, calls } = clientWith((c) => {
      if (!c.url.pathname.endsWith('/legislation/as-of')) return { body: { success: true, document: { ...fakeDocument(3, 50, { celex }), ...extra } } };
      return typeof asOf === 'number' ? { status: asOf, body: { success: false, code: 'UPSTREAM_ERROR', error: 'down' } } : { body: { success: true, document: celex, asOf: (c.body as any).asOf, ...asOf } };
    }, { maxRetries: 0 });
    const tool = tools.find((t) => t.name === 'lex_check_citation')!;
    return { calls, article: (parseText(await runTool(tool, z.object(tool.inputSchema).parse({ identifier: celex, article, date }), client)) as any).article };
  };
  it('the article is read in the version for today', async () => {
    const { calls, article } = await ask(BASE, 'Article 2(1)', newer, { asOfResolved: true, asOfVersion: version, provision: { id: 'art_2', number: 'Article 2', title: 'Scope', text: 'The text of today.' } });
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual({ document: BASE, asOf: today, provision: 'art_2' });
    expect(article).toMatchObject({ found: true, foundAsPublished: true, checkedIn: V, checkedFor: today, excerpt: 'The text of today.' });
  });
  it('an article deleted since is not confirmed, and none of its old text is shown', async () => {
    const gone = { asOfResolved: false, asOfReason: 'article_not_in_version', asOfVersion: version };
    const { article } = await ask(BASE, '2', newer, gone);
    expect(article).toMatchObject({ found: false, foundAsPublished: true, checkedIn: V, note: expect.stringMatching(/deleted or renumbered/) });
    expect(article).not.toHaveProperty('excerpt');
    expect((await ask(BASE, '99', newer, gone)).article).toMatchObject({ found: false, foundAsPublished: false, note: expect.stringMatching(/not in the act as published either/) });
  });
  it('an article inserted since is found', async () => {
    const { article } = await ask(BASE, '99', newer, { asOfResolved: true, asOfVersion: version, provision: { id: 'art_99', text: 'New.' } });
    expect(article).toMatchObject({ found: true, foundAsPublished: false, checkedIn: V, note: expect.stringMatching(/later amendment inserted it/) });
  });
  it('a date in the past is asked for itself, one in the future as today', async () => {
    expect((await ask(BASE, '2', newer, {}, '2025-03-01')).calls[1].body).toMatchObject({ asOf: '2025-03-01' });
    expect((await ask(BASE, '2', newer, {}, '2999-01-01')).calls[1].body).toMatchObject({ asOf: today });
  });
  it('not established or failed: the published text stands, and the note says what is not known', async () => {
    for (const [answer, why] of [[{ asOfResolved: false, asOfReason: 'amendment_not_consolidated', asOfVersion: version }, 'amendment_not_consolidated'], [503, 'the lookup failed'], [{}, 'does not say']] as const) {
      const { article } = await ask(BASE, '2', newer, answer as any);
      expect(article).toMatchObject({ found: true, checkedIn: BASE, excerpt: expect.any(String) });
      expect(article.note).toMatch(/^This is the text as published; .* was not established \(/);
      expect(article.note).toContain(why);
    }
  });
  it('no lookup for a consolidated CELEX, or an act that has ended when no date is given', async () => {
    const old = await ask('02024R1689-20250101', '2', newer);
    expect(old.calls).toHaveLength(1);
    expect(old.article.note).toMatch(/^This is the text of this consolidated version; the newer version may have changed the article\./);
    expect((await ask(BASE, '2', { ...newer, inForce: false, notInForceReason: 'repealed' })).calls).toHaveLength(1);
    expect((await ask(BASE, '2', { ...newer, inForce: false, notInForceReason: 'repealed' }, {}, '2025-03-01')).calls).toHaveLength(2);
  });
  it('nothing is said when no newer version is reported, or the article is not found', async () => {
    for (const extra of [{}, { consolidationStatus: 'no_newer_version' }, { consolidationStatus: 'unknown' }]) expect((await ask(BASE, '2', extra)).article).not.toHaveProperty('note');
    expect((await ask(BASE, '99', { consolidationStatus: 'newer_version_exists' })).article).toMatchObject({ found: false, note: expect.stringMatching(/is not among/) });
  });
});

describe('what the model is told', () => {
  const text = (name: string) => tools.find((t) => t.name === name)!.description;
  it('the default is the act as first published, and how to get the current wording', () => {
    expect(text('lex_get_document')).toMatch(/as first published/);
    expect(text('lex_get_document')).toMatch(/wording "current"/);
    expect(text('lex_get_document')).toMatch(/asOfResolved/);
    expect(SERVER_INSTRUCTIONS).toMatch(/wording "current"/);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(4_000);
  });
  it('a repealed act resolves too, and no_newer_version is not "never amended"', () => {
    for (const t of [text('lex_get_document'), SERVER_INSTRUCTIONS]) expect(t).toMatch(/repealed act[^.]*last wording[^.]*inForce: false/);
    expect(text('lex_get_document')).toMatch(/no_newer_version does not mean never amended/);
    expect(text('lex_semantic_legislation')).toMatch(/no_newer_version: an amendment may await consolidation/);
  });
});
