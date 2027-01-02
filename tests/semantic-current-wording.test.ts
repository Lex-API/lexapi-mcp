// lex_semantic_legislation with consolidationStatus and `wording: "current"`
// (LexAPI API 3.7.0), and the numbers and answers of /resolve (API 3.6.0).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runTool, SERVER_INSTRUCTIONS } from '../src/server.js';
import { tools } from '../src/tools.js';
import { clientWith, fakeDocument, parseText, type Call } from './helpers.js';

type Reply = { status?: number; body?: unknown };
const tool = (name: string) => tools.find((t) => t.name === name)!;
async function call(name: string, args: Record<string, unknown>, reply: (c: Call) => Reply) {
  const { client, calls } = clientWith(reply, { maxRetries: 0 });
  const result = await runTool(tool(name), z.object(tool(name).inputSchema).parse(args), client);
  const text = (result.content[0] as { text: string }).text;
  return { calls, paths: calls.map((c) => c.url.pathname.replace('/api/v1', '')), result, text, data: result.isError ? undefined : parseText(result as any) as any };
}
const error = (status: number, code: string, message: string): Reply => ({ status, body: { success: false, error: { code, message } } });

const TODAY = '2026-12-23';
const checkedAt = '2026-12-23T01:19:50.000Z';
const AI_ACT = '02024R1689-20260727';
const newer = {
  consolidationStatus: 'newer_version_exists', consolidationCheckedAt: checkedAt,
  latestConsolidated: { celex: AI_ACT, date: '2026-07-27', source: 'cellar' },
};
const indexed = { law_id: '32024R1689', law_title: 'AI Act', article_ref: 'art_4', language: 'en', score: 0.81, inForce: true, snippet: 'As first published.', ...newer };
const swapped = {
  law_id: AI_ACT, law_title: 'AI Act (consolidated)', article_ref: 'art_4', language: 'en', score: 0.81, inForce: true, snippet: 'As amended.',
  consolidated: true, consolidatedAsOf: '2026-07-27', baseCelex: '32024R1689', consolidatedNote: 'The act as amended …',
  asOf: TODAY, asOfResolved: true, asOfVersion: { celex: AI_ACT, date: '2026-07-27', kind: 'consolidated', checkedAt },
  matchedVersion: { law_id: '32024R1689' }, consolidationStatus: 'no_newer_version', consolidationCheckedAt: checkedAt,
};
const unresolved = (law_id: string, article_ref: string, asOfReason: string, more = {}) => ({
  law_id, law_title: law_id, article_ref, language: 'en', score: 0.8, inForce: true, asOf: TODAY, asOfResolved: false, asOfReason, ...more,
});
const search = (args: Record<string, unknown>, results: unknown[], more = {}) =>
  call('lex_semantic_legislation', { query: 'AI literacy', min_score: 0.5, ...args }, () => ({ body: { success: true, resultCount: results.length, results, ...more } }));
const asked = (results: unknown[]) => search({ wording: 'current' }, results, { asOf: TODAY, asOfSummary: { liveFetches: 1, unresolved: 0 } });

describe('lex_semantic_legislation: is there newer wording', () => {
  it('passes the status, the newer version and the repeal notice on, as the API gives them', async () => {
    const newestConsolidated = { celex: '02024R0370-20240423', date: '2024-04-23', source: 'cellar', availableLanguages: ['et'] };
    const repealNotice = { celex: '02001R0044-20150110', date: '2015-01-10', repealedBy: ['32012R1215'], previousVersion: { celex: '02001R0044-20150109', date: '2015-01-09' } };
    const rows = [indexed,
      { law_id: '32024R0370', article_ref: 'art_1', consolidationStatus: 'newer_version_exists', newestConsolidated },
      { law_id: '32001R0044', article_ref: 'art_5', inForce: false, notInForceReason: 'no_longer_in_force', consolidationStatus: 'unknown', repealNotice },
      { law_id: '32022R2065', article_ref: 'art_16', consolidationStatus: 'no_newer_version', upcomingConsolidated: { celex: '02022R2065-20270101', date: '2027-01-01', source: 'cellar' } }];
    const { calls, data } = await search({}, rows);
    expect(data.results).toEqual(rows);
    expect(calls[0].body).not.toHaveProperty('wording');
    expect(data).not.toHaveProperty('wordingNote');
  });

  it('an API without the fields: they are left out, never "no newer version"', async () => {
    const { text, data } = await search({}, [{ law_id: '32024R1689', article_ref: 'art_4', snippet: 's' }]);
    expect(data.results).toEqual([{ law_id: '32024R1689', article_ref: 'art_4', snippet: 's' }]);
    expect(text).not.toMatch(/onsolidat|newer/);
  });

  it('lex_research passes them on too', async () => {
    const { data } = await call('lex_research', { query: 'AI literacy', min_score: 0.5, kinds: ['legislation'] }, () => ({ body: { success: true, results: [indexed] } }));
    expect(data.results[0]).toMatchObject({ law_id: '32024R1689', ...newer });
  });
});

describe('lex_semantic_legislation: wording "current"', () => {
  it('is sent, and a resolved hit names its version', async () => {
    const { calls, data } = await asked([swapped]);
    expect(calls[0].body).toEqual({ query: 'AI literacy', min_score: 0.5, wording: 'current', limit: 10 });
    expect(data).toMatchObject({ asOf: TODAY, results: [swapped] });
    expect(data.citing).toMatch(/without legal force/);
    expect(data).not.toHaveProperty('asOfCaveat');
    expect(data).not.toHaveProperty('wordingNote');
    expect((await search({ wording: 'exact' }, [indexed])).data).not.toHaveProperty('wordingNote');
  });

  it('keeps inForce null (not known) and the note beside a newer version', async () => {
    const asOfNote = '02022R2065-20221027 is newer, but only corrects other languages: this is the current wording in this language.';
    const { data } = await asked([{ ...swapped, inForce: null, asOfNote }]);
    expect(data.results[0]).toMatchObject({ inForce: null, asOfNote });
    expect((await search({}, [{ ...indexed, inForce: null }])).data.results[0]).not.toHaveProperty('inForce');
  });

  it('unresolved hits: no text, each with its reason, what the reasons mean and what follows', async () => {
    const version = { asOfVersion: { celex: '02013R0575-20260626', date: '2026-06-26', kind: 'consolidated', checkedAt } };
    const { data } = await asked([swapped,
      unresolved('32013R0575', 'art_92', 'fetch_timeout', version),
      unresolved('32014L0065', 'art_1', 'amendment_not_consolidated', newer),
      unresolved('32016R0679', 'rct_26', 'part_not_resolvable'),
      unresolved('32099R9999', 'art_1', 'version_not_listed', { inForce: null, asOfNote: 'The Publications Office has no document with the CELEX number 32099R9999.' }),
      unresolved('32002L0058', 'art_5', 'insufficient_credits'),
      unresolved('32003R0001', 'art_5', 'some_new_reason')]);
    for (const h of data.results.slice(1)) expect(Object.keys(h).filter((k) => k === 'text' || k === 'snippet')).toEqual([]);
    expect(data.results[1]).toMatchObject({ asOfReason: 'fetch_timeout', ...version });
    expect(data.results[2]).toMatchObject({ asOfReason: 'amendment_not_consolidated', latestConsolidated: newer.latestConsolidated });
    expect(data.results[4].asOfNote).toMatch(/no document with the CELEX number/);
    expect(data.asOfCaveat).toMatchObject({
      note: expect.stringMatching(/^Unresolved hits carry no text: it is not established as the current wording\./),
      retryable: ['32013R0575 art_92 (fetch_timeout)'],
      needsCredits: ['32002L0058 art_5 (insufficient_credits)'],
      unavailable: ['32014L0065 art_1 (amendment_not_consolidated)', '32016R0679 rct_26 (part_not_resolvable)', '32099R9999 art_1 (version_not_listed)', '32003R0001 art_5 (some_new_reason)'],
      guidance: [expect.stringMatching(/^retryable: /), expect.stringMatching(/^needsCredits: /)],
    });
    expect(Object.keys(data.asOfCaveat.meaning).sort()).toEqual(['amendment_not_consolidated', 'fetch_timeout', 'insufficient_credits', 'part_not_resolvable', 'version_not_listed']);
    expect(data.asOfCaveat.meaning.part_not_resolvable).toMatch(/annex, recitals/);
    expect(data.asOfCaveat.meaning.version_not_listed).toMatch(/does not list the act, or not the newer version/);
    expect(JSON.stringify(data.asOfCaveat)).not.toMatch(/indexed text, not established|returned text/);
  });

  it('every reason the API gives here has a meaning', async () => {
    const reasons = ['amendment_not_consolidated', 'version_list_unavailable', 'version_not_listed', 'repealed_wording_not_established', 'version_lookup_cap',
      'act_type_not_supported', 'not_in_language', 'text_unavailable', 'article_not_in_version', 'article_unknown', 'part_not_resolvable', 'provision_ambiguous',
      'version_not_parsed', 'fetch_budget_exhausted', 'fetch_pending', 'fetch_capacity', 'fetch_failed', 'fetch_timeout', 'request_deadline', 'insufficient_credits', 'credit_check_failed'];
    const { data } = await asked(reasons.map((r) => unresolved('32016R0679', 'art_1', r)));
    expect(Object.keys(data.asOfCaveat.meaning).sort()).toEqual([...reasons].sort());
  });

  it('together with asOf it is refused before a call is made', async () => {
    const { result, calls, text } = await search({ wording: 'current', asOf: '2020-01-01' }, []);
    expect(result.isError).toBe(true);
    expect(text).toMatch(/not both/);
    expect(calls).toHaveLength(0);
    expect(() => z.object(tool('lex_semantic_legislation').inputSchema).parse({ query: 'x', wording: 'latest' })).toThrow();
  });

  it('an API that ignores it: the answer says it was not applied', async () => {
    const { data } = await search({ wording: 'current' }, [{ law_id: '32024R1689', article_ref: 'art_4', snippet: 'As first published.' }]);
    expect(data.wordingNote).toMatch(/was not applied/);
    expect(data.results[0]).not.toHaveProperty('asOfResolved');
    expect((await search({ wording: 'current' }, [])).data).not.toHaveProperty('wordingNote');
  });
});

describe('lex_resolve', () => {
  it('no document: celex null and the reason the API gives, not an error', async () => {
    const message = 'Could not resolve identifier to a CELEX: 32025D467. It fits more than one document: 32025D0467 and 32025D00467.';
    const { data } = await call('lex_resolve', { identifier: '32025D467' }, () => error(404, 'NOT_FOUND', message));
    expect(data).toEqual({ identifier: '32025D467', celex: null, reason: message });
  });

  it('what is not an answer about the identifier stays an error', async () => {
    for (const reply of [error(502, 'UPSTREAM_ERROR', 'Could not check with the Publications Office; retry later'), error(404, 'NOT_FOUND', 'Unknown API endpoint'), { status: 404, body: {} }]) {
      expect((await call('lex_resolve', { identifier: '32016R679' }, () => reply)).result.isError).toBe(true);
    }
  });
});

describe('numbers with slashes and without leading zeros', () => {
  const resolved = (celex: string, verified: boolean): Reply => ({ body: { success: true, identifierType: 'celex', resolvedVia: 'celex', verified, celex, urls: {} } });
  const metadata = (celex: string): Reply => ({ body: { success: true, metadata: { ...fakeDocument(), content: undefined, celex, celexNumber: celex } } });
  const SLASHED = ['12012E/TXT', '02016E/TXT-20240901', '12007L/PRO/A/08', 'C2012/326/01', 'C/2026/06429'];

  it('lex_check_citation reads a slashed number, bare or resolved from a link', async () => {
    for (const celex of SLASHED) {
      const bare = await call('lex_check_citation', { identifier: celex.toLowerCase() }, () => metadata(celex));
      expect(bare.paths, celex).toEqual(['/documents/metadata']);
      expect(bare.calls[0].body).toEqual({ celexNumber: celex });
      expect(bare.data, celex).toMatchObject({ identifierType: 'celex', celex, exists: true });
      const link = await call('lex_check_citation', { identifier: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${celex}` }, (c) => (c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'url', resolvedVia: 'url', verified: true, celex } } : metadata(celex)));
      expect(link.data, celex).toMatchObject({ celex, exists: true, basis: { celex: 'lex_resolve (url; confirmed by a register)' } });
    }
  });

  it('an API that does not take a slashed number: unknown, with its answer', async () => {
    const { data } = await call('lex_check_citation', { identifier: '12012E/TXT' }, () => error(400, 'INVALID_CELEX', 'CELEX number should be alphanumeric'));
    expect(data).toMatchObject({ celex: '12012E/TXT', exists: 'unknown', inForce: 'unknown', notChecked: [{ reason: 'rejected', error: expect.stringMatching(/INVALID_CELEX/) }] });
  });

  it('a case number, a bare year/number and a link are still not a CELEX', async () => {
    for (const identifier of ['2016/679', 'C-311/18', 'C/2016', '32016R0679/EN', 'Regulation 2016/679']) {
      const { data, calls } = await call('lex_check_citation', { identifier }, () => ({ body: {} }));
      expect(calls, identifier).toHaveLength(0);
      expect(data, identifier).toMatchObject({ identifierType: 'unrecognised', exists: 'unknown' });
    }
  });

  // As printed, short, old, mistyped or in a form that is no standard one: a 404 for them says nothing about the document meant.
  const NOT_COMPLETE = ['32016R679', '62010CJ468', '02016R679-20160504', '52006PC5', '32013R952R(04)', '32013R0952R(4)', '12012E',
    'C/2026/6429', 'C/2026/06603', '12012E/PRO/2', '12012E/PRO/99', 'C2012/326/1', '12007L/PRO/A/8', '52026XC6603', '02024D1459-20240214',
    // Numbered by date, without the (01) that follows it.
    '21994A1223', '22016A9999', '32017H0615', '32018H0604', '32010Q0615', '32010Y0615R(01)', '42010Y0615', '02002A0515-20100101',
    // EUR-Lex has no parliamentary questions after 2014.
    '92015E001234', '92016E001234',
    // Case law other than judgments, orders and opinions.
    '62019CA0123', '62010CJ468', '42024Y3526', '32021M9999', '62014CN0123', '61962J0026', '62962J0026',
    '92009E1', 'E2019C1', '12012E16', '3206R0679', '72016L0680XXX', '32016R067'];
  // Of these, the ones with digits or a letter missing: the API is asked which number they stand for.
  const SHORT = ['32016R679', '62010CJ468', '02016R679-20160504', '52006PC5', '32013R952R(04)', '32013R0952R(4)', 'C/2026/6429', '12012E/PRO/2', 'C2012/326/1',
    '12007L/PRO/A/8', '52026XC6603', '61962J0026', '62962J0026', '92009E1', 'E2019C1', '12012E16', '32016R067'];
  const COMPLETE = ['32016R9999', '32024R9999', '32024L9999', '32019D9999(01)', '32017D0615', '32013R0952R(99)', '32024D99999', '32016H9999', '32017H0615(99)', '22016A9999(01)', '21994A1223(99)', '32010Y0615(09)R(01)',
    '52020PC9999', '52021PC9999', '12012E999', '92009E999999', '92014E999999', '02016R0679-20200101', '02000A1215(01)-20990101', '02024D01459-20990101'];
  // What was asked, and the search the note names.
  const CASES: [string, string][] = [['62012CJ0594', 'C-594/12'], ['62015CO0698', 'C-698/15'], ['62019CC0794', 'C-794/19'], ['62016CJ9999', 'C-9999/16'], ['62012CO0594(01)', 'C-594/12'], ['62005CJ0003', 'C-3/05'], ['61990CJ0006', 'C-6/90'],
    ['62025TJ0204', 'T-204/25'], ['61989TO0001', 'T-1/89'], ['62008FJ0035', 'F-35/08'], ['62005FO0001', 'F-1/05'],
    // The titles of cases up to 1989 say "Case 294/83" as a rule.
    ['61983CJ0294', '294/83'], ['61988CJ0262', '262/88'], ['61964CJ0058', '58/64'], ['61962CJ0029', '29/62']];

  it('lex_check_citation: not found is "does not exist" only for a number in its complete standard form', async () => {
    for (const identifier of NOT_COMPLETE) {
      for (const article of [undefined, '1']) {
        // An API that gives a short number back as it is.
        const { data, calls } = await call('lex_check_citation', { identifier, article }, (c) => (c.url.pathname.endsWith('/resolve') ? resolved(identifier, false) : error(404, 'NOT_FOUND', `Document ${identifier} does not exist on EUR-Lex`)));
        expect(calls.map((c) => c.body), identifier).toMatchObject([...(SHORT.includes(identifier) ? [{ identifier }] : []), { celexNumber: identifier }]); // no other number is tried
        expect(data, identifier).toMatchObject({ celex: identifier, exists: 'unknown', inForce: 'unknown', notChecked: [{ reason: 'not_found', error: expect.stringContaining(identifier), note: expect.stringMatching(/complete standard form.*lex_resolve/) }] });
      }
    }
    for (const identifier of COMPLETE) {
      expect((await call('lex_check_citation', { identifier }, () => error(404, 'NOT_FOUND', 'does not exist'))).data.exists, identifier).toBe(false);
    }
    // One that is found exists, whatever its form.
    for (const celex of ['32003X1', '32024D1459']) expect((await call('lex_check_citation', { identifier: celex }, (c) => (c.url.pathname.endsWith('/resolve') ? resolved(celex, false) : metadata(celex)))).data).toMatchObject({ celex, exists: true });
  });

  it('lex_check_citation: a number that is cut short is resolved, and the document it stands for is checked', async () => {
    for (const [identifier, celex] of [['32016R679', '32016R0679'], ['celex:32016r679', '32016R0679'], ['62010CJ468', '62010CJ0468'], ['02016R679-20160504', '02016R0679-20160504'],
      ['32013R0952R(4)', '32013R0952R(04)'], ['C/2026/6429', 'C/2026/06429'], ['12012E/PRO/2', '12012E/PRO/02'], ['12016E17', '12016E017'], ['52026XC6603', '52026XC06603']]) {
      const { data, calls, paths } = await call('lex_check_citation', { identifier }, (c) => (c.url.pathname.endsWith('/resolve') ? resolved(celex, true) : metadata(celex)));
      expect(paths, identifier).toEqual(['/resolve', '/documents/metadata']);
      expect(calls[1].body, identifier).toEqual({ celexNumber: celex });
      expect(data, identifier).toMatchObject({ identifier, identifierType: 'celex', celex, exists: true });
      // A typing error can be the short form of another act: the completion is shown.
      expect(data.basis.celex, identifier).toBe(`${identifier.replace('celex:', '').toUpperCase()} is not a complete number; lex_resolve gave ${celex}, confirmed by a register`);
    }
    // Encoded twice, and complete.
    const twice = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%253A12012E%252FTXT';
    expect((await call('lex_check_citation', { identifier: twice }, (c) => (c.url.pathname.endsWith('/resolve') ? { body: { success: true, identifierType: 'url', resolvedVia: 'url', verified: true, celex: '12012E/TXT' } } : metadata('12012E/TXT')))).data)
      .toMatchObject({ celex: '12012E/TXT', exists: true, basis: { celex: 'lex_resolve (url; confirmed by a register)' } });
    // The register has the number and the read does not find it.
    expect((await call('lex_check_citation', { identifier: '32016R679' }, (c) => (c.url.pathname.endsWith('/resolve') ? resolved('32016R0679', true) : error(404, 'NOT_FOUND', 'does not exist')))).data)
      .toMatchObject({ celex: '32016R0679', exists: 'unknown' });
    // A number that is not cut short costs no lookup.
    for (const identifier of ['32016R0679', '12016EN02', '12016E017', '12012E', '12012E/TXT', '12012E/PRO/02', 'C/2026/06429', '32019D0003(01)', '32024D1459', '21994A1223', '92009E000001', 'E2019C0001', '71964L0221GBR_36781']) {
      expect((await call('lex_check_citation', { identifier }, () => metadata(identifier))).paths, identifier).toEqual(['/documents/metadata']);
    }
  });

  // Not looked up (verified: false), and shorter than the number given: it can be another document's.
  it('lex_check_citation: another number than the one given is read only when it was looked up', async () => {
    const link = (number: string) => `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${number}`;
    const ask = (identifier: string, celex: string, article?: string) => call('lex_check_citation', { identifier, article }, (c) => (c.url.pathname.endsWith('/resolve')
      ? { body: { success: true, identifierType: identifier.startsWith('http') ? 'url' : 'celex', resolvedVia: 'celex', verified: false, celex, urls: {} } } : metadata(celex)));
    for (const [identifier, celex] of [['32019D0003(01)R(1)', '32019D0003'], ['32019D0003(01)R(1)_SUM', '32019D0003'], ['32019D0003(01)R(01)_SUM', '32019D0003'], [link('12012E/TXT'), '12012E'], [link('12012E/TXT&from=EN'), '12012E'], [link('32019D0166%2801%29'), '32019D0166'],
      [link('x').replace('CELEX:x', 'CELEX%253A12012E%252FTXT'), '12012E']]) { // encoded twice
      for (const article of [undefined, '1']) {
        const { data, paths } = await ask(identifier, celex, article);
        expect(paths, identifier).toEqual(['/resolve']);
        expect(data, identifier).toMatchObject({ identifier, exists: 'unknown', inForce: 'unknown', notChecked: [{ call: 'lex_resolve', reason: 'different_document', note: expect.stringContaining(`The answer was ${celex}, without a lookup.`) }] });
        expect(data, identifier).not.toHaveProperty('celex');
      }
    }
    // A link with an ELI and a number: the API says that it read the number.
    const both = await ask('https://eur-lex.europa.eu/eli/treaty/tfeu_2016/oj?uri=CELEX:12012E/TXT', '12012E');
    expect(both.paths).toEqual(['/resolve']);
    expect(both.data).toMatchObject({ exists: 'unknown', notChecked: [{ reason: 'different_document' }] });
    // The number as given, or without its tags.
    for (const [identifier, celex] of [['32016R679', '32016R679'], ['32013R0952R(4)', '32013R0952R(4)'], ['celex:62018cj0311_sum', '62018CJ0311'], ['62018CJ0311_RES_SUM', '62018CJ0311'], ['32016R679_SUM', '32016R679'],
      [link('32019D0003(01)R(01)'), '32019D0003(01)R(01)'], [link('32019D0003%2801%29&from=EN'), '32019D0003(01)'], [link('62018CJ0311_SUM'), '62018CJ0311_SUM'], [link('62018CJ0311_SUM'), '62018CJ0311'], [link('32016R0679:EN:NOT'), '32016R0679'],
      [link('32016R0679/EN'), '32016R0679'], [link('12012E/TXT'), '12012E/TXT'], [link('C/2026/06429'), 'C/2026/06429'], [link('12012E'), '12012E'],
      [link('x').replace('CELEX:x', 'CELEX%253A32019D0003%252801%2529'), '32019D0003(01)'], [link('32016R0679&x=100%25'), '32016R0679'], [link('32016R0679&x=%'), '32016R0679']]) {
      const { data } = await ask(identifier, celex);
      expect(data, identifier).toMatchObject({ celex, exists: true, basis: { celex: 'lex_resolve (celex; read off the identifier, not looked up)' } });
    }
  });

  it('lex_check_citation: a short number that fits none or more than one document is unknown, with the reason', async () => {
    for (const [identifier, reason] of [['32025D467', 'It fits more than one document: 32025D0467 and 32025D00467.'], ['61962J0026', 'Case-law numbers now have two letters: try 61962CJ0026.'], ['62012CJ594', 'The Publications Office has no document 62012CJ594 or 62012CJ0594.']]) {
      const { data, paths } = await call('lex_check_citation', { identifier }, () => error(404, 'NOT_FOUND', `Could not resolve identifier to a CELEX: ${identifier}. ${reason}`));
      expect(paths, identifier).toEqual(['/resolve']);
      expect(data, identifier).toMatchObject({ identifierType: 'celex', exists: 'unknown', inForce: 'unknown', notChecked: [{ call: 'lex_resolve', reason: 'not_found' }] });
      expect(data.notChecked[0].error, identifier).toContain(reason.slice(0, -1));
      expect(data.notChecked[0].note, identifier).toMatch(/^The number did not resolve to one document; the error says why\./);
      // A case number: the judgment can have the number of another case.
      expect(/lex_search with query: "C-594\/12"/.test(data.notChecked[0].note), identifier).toBe(identifier === '62012CJ594');
    }
  });

  const historyReply = (c: Call): Reply => (c.url.pathname.includes('cited-by') ? { body: { success: true, citedBy: [] } } : error(404, 'NOT_FOUND', 'does not exist'));

  it('a case number that is not found: unknown, and the search that finds the judgment in joined cases', async () => {
    for (const [identifier, query] of CASES) {
      const old = !/^[CTF]-/.test(query);
      const answers = [
        ...await Promise.all([undefined, '1'].map(async (article) => (await call('lex_check_citation', { identifier, article }, () => error(404, 'NOT_FOUND', 'does not exist'))).data)),
        (await call('lex_check_citation', { identifier: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${identifier}` }, (c) => (c.url.pathname.endsWith('/resolve')
          ? { body: { success: true, identifierType: 'url', resolvedVia: 'url', verified: false, celex: identifier } } : error(404, 'NOT_FOUND', 'does not exist')))).data,
      ];
      for (const data of answers) expect(data, identifier).toMatchObject({ celex: identifier, exists: 'unknown', inForce: 'unknown', notChecked: [{ reason: 'not_found' }] });
      const history = (await call('lex_act_history', { celexNumber: identifier }, historyReply)).data;
      expect(history, identifier).toMatchObject({ exists: 'unknown' });
      for (const note of [...answers.map((d) => d.notChecked[0].note), history.note]) {
        expect(note, identifier).toMatch(/joined cases the number of the first case only/);
        expect(note, identifier).toContain(`lex_search with query: "${query}" (with the quotation marks) and textScope: title.`);
        expect(/Other documents, such as regulations/.test(note), identifier).toBe(old);
        // The judgment can be there without a hit: "Joined Cases C-501/12 to C-506/12" is the title for C-503/12.
        expect(note, identifier).toMatch(old ? /No hit does not settle it: .*as a range \(28 to 30-62\)\. Search the parties too\.$/ : /No hit does not settle it: .*as a range \(C-501\/12 to C-506\/12\)\. Search the parties too\.$/);
      }
    }
    // The call the note names is one lex_search takes.
    const { calls } = await call('lex_search', { query: '"C-594/12"', textScope: 'title' }, () => ({ body: { success: true, results: [] } }));
    expect(calls[0].body).toMatchObject({ query: '"C-594/12"', textScope: 'title' });
  });

  it('a decision, recommendation or act of type B since 2023: unknown, and the number with five digits', async () => {
    for (const [identifier, other] of [['32024D9999', '32024D09999'], ['32024D1459', '32024D01459'], ['32025H2345', '32025H02345'], ['32023B0207', '32023B00207']]) {
      const { data } = await call('lex_check_citation', { identifier }, () => error(404, 'NOT_FOUND', 'does not exist'));
      const history = (await call('lex_act_history', { celexNumber: identifier }, historyReply)).data;
      expect(data, identifier).toMatchObject({ exists: 'unknown', notChecked: [{ reason: 'not_found' }] });
      expect(history.exists, identifier).toBe('unknown');
      for (const note of [data.notChecked[0].note, history.note]) expect(note, identifier).toMatch(new RegExp(`four or five digits: check ${other} too\\. If neither is found`));
      expect((await call('lex_check_citation', { identifier: other }, () => error(404, 'NOT_FOUND', 'does not exist'))).data.exists, other).toBe(false);
    }
    // One whose number is a date can have a (01): the general note.
    expect((await call('lex_check_citation', { identifier: '32024H0615' }, () => error(404, 'NOT_FOUND', 'does not exist'))).data.notChecked[0].note).toMatch(/complete standard form/);
  });

  it('lex_act_history says the same', async () => {
    const reply = historyReply;
    for (const celexNumber of ['32016R679', 'C/2026/6429', '12012E/PRO/2', '21994A1223', '32017H0615']) {
      expect((await call('lex_act_history', { celexNumber }, reply)).data, celexNumber).toMatchObject({ exists: 'unknown', note: expect.stringMatching(/complete standard form/) });
    }
    for (const celexNumber of ['32016R9999', '32024R9999', '32024L9999', '52020PC9999']) expect((await call('lex_act_history', { celexNumber }, reply)).data.exists, celexNumber).toBe(false);
    // The number of the base act is worked out: a consolidated agreement (sector 2) has none in sector 3.
    expect((await call('lex_act_history', { celexNumber: '02002A0515(02)-20100101' }, reply)).data).toMatchObject({ celex: '32002A0515(02)', exists: 'unknown', note: expect.stringMatching(/base act/) });
  });

  it('a number that lex_resolve found or worked out, and the read does not: unknown, with both answers', async () => {
    const ask = (identifier: string, celex: string, verified: boolean, identifierType = 'eli') => call('lex_check_citation', { identifier }, (c) => (c.url.pathname.endsWith('/resolve')
      ? { body: { success: true, identifierType, resolvedVia: identifierType, verified, celex } } : error(404, 'NOT_FOUND', `Document ${celex} does not exist on EUR-Lex`)));
    const eli = 'http://data.europa.eu/eli/dec/2019/166/oj';
    for (const [identifier, celex, type, basis = `lex_resolve (${type}; confirmed by a register)`] of [['62025TJ0204_EXT', '62025TJ0204_EXT', 'celex'], [eli, '32019D0003(01)', 'eli'],
      ['https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R679', '32016R0679', 'url', 'the number in the link is not a complete number; lex_resolve gave 32016R0679, confirmed by a register']]) {
      const { data } = await ask(identifier, celex, true, type);
      expect(data, identifier).toMatchObject({ celex, exists: 'unknown', inForce: 'unknown', basis: { celex: basis } });
      expect(data.notChecked[0], identifier).toMatchObject({ call: 'lex_get_metadata', reason: 'not_found', error: expect.stringContaining('does not exist'), note: expect.stringMatching(/lex_resolve.*register.*disagree/) });
    }
    // Worked out from the ELI and not confirmed: the ELI's document can have another number.
    expect((await ask(eli, '32019D0166', false)).data).toMatchObject({ celex: '32019D0166', exists: 'unknown', notChecked: [{ note: expect.stringMatching(/worked out from the identifier/) }] });
    // Cut short in the link: another document's number.
    expect((await ask('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32019D0166(01)', '32019D0166', false, 'url')).data).toMatchObject({ exists: 'unknown', notChecked: [{ reason: 'different_document' }] });
    // Read off a link as it stands there: the read's answer counts.
    for (const link of ['https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32013R0952R(99)', 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32013R0952R%2899%29&from=EN']) {
      expect((await ask(link, '32013R0952R(99)', false, 'url')).data.exists, link).toBe(false);
    }
  });

  it('an ELI of any type is resolved, and nothing is said about a number it does not hold', async () => {
    for (const [identifier, celex] of [['eli/treaty/tfeu_2016/oj', '12016E/TXT'], ['http://data.europa.eu/eli/treaty/tfeu_2016/oj', '12016E/TXT'], ['https://eur-lex.europa.eu/eli/treaty/tfeu_2012/pro_2/oj', '12012E/PRO/02'], ['eli/C/2026/6429/oj', 'C/2026/06429']]) {
      const { data, calls } = await call('lex_check_citation', { identifier }, (c) => (c.url.pathname.endsWith('/resolve')
        ? { body: { success: true, identifierType: 'eli', resolvedVia: 'eli-cellar', verified: true, celex } } : metadata(celex)));
      expect(calls[0].body, identifier).toEqual({ identifier });
      expect(data, identifier).toMatchObject({ identifierType: 'eli', celex, exists: true, basis: { celex: 'lex_resolve (eli-cellar; confirmed by a register)' } });
    }
  });

  it('an ELI without a CELEX: unknown, and the note does not say more than the error', async () => {
    for (const why of ['The Publications Office has a document with this ELI, but no CELEX number for it.', 'The Publications Office has no document with the ELI http://data.europa.eu/eli/dec/2019/1080/oj.']) {
      const { data } = await call('lex_check_citation', { identifier: 'eli/dec/2019/1080/oj' }, () => error(404, 'NOT_FOUND', `Could not resolve identifier to a CELEX: eli/dec/2019/1080/oj. ${why}`));
      expect(data).toMatchObject({ identifierType: 'eli', exists: 'unknown', inForce: 'unknown', notChecked: [{ what: 'everything: no CELEX number was established for the identifier', error: expect.stringContaining(why.slice(0, -1)),
        note: 'No CELEX number was found for this ELI, so the document could not be checked. This does not show that it does not exist.' }] });
    }
  });

  it('the document tools take a slashed number, and send it as one path segment', async () => {
    const versions = await call('lex_document_versions', { celexNumber: '12012E/TXT' }, () => ({ body: { success: true, versions: [] } }));
    expect(versions.paths).toEqual(['/documents/12012E%2FTXT/versions']);
    const schema = z.object(tool('lex_get_document').inputSchema);
    for (const celexNumber of [...SLASHED, 'celex:12012e/txt', 'C1983/355/']) expect(schema.safeParse({ celexNumber }).success, celexNumber).toBe(true);
    for (const celexNumber of ['2016/679', '32016R0679/EN', 'eli/reg/2016/679/oj', '12012E/../x', '12012E/', '/12012E']) expect(schema.safeParse({ celexNumber }).success, celexNumber).toBe(false);
  });
});

describe('what the model is told', () => {
  it('the version for today is wording "current", not today\'s date as asOf', () => {
    for (const text of [SERVER_INSTRUCTIONS, tool('lex_semantic_legislation').description]) {
      expect(text).toMatch(/wording "current"/);
      expect(text).toMatch(/consolidationStatus/);
      expect(text).not.toMatch(/today's date/);
    }
    expect(tool('lex_resolve').description).toMatch(/celex: null with a reason/);
  });

  it('where the rule for today is given, it says that a repealed act resolves too', () => {
    for (const text of [SERVER_INSTRUCTIONS, tool('lex_semantic_legislation').description]) {
      expect(text).toMatch(/For today's version, pass wording "current"[^.]*asOfResolved[^.]*check inForce: a repealed act resolves too, to its last wording/);
    }
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toMatch(/On `lex_semantic_legislation`, for today's version pass `wording: "current"`[^\n]*check `inForce`: a repealed act resolves too, to its last wording/);
  });

  it('a known version is read with lex_get_document, and the workflow tools name consolidationStatus', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/If the consolidated version for a date is known, lex_get_document reads it/);
    expect(tool('lex_check_citation').description).toMatch(/A case number that is not found is "unknown" too: joined cases have the number of the first/);
    for (const name of ['lex_check_citation', 'lex_act_history']) expect(tool(name).description, name).toMatch(/consolidationStatus says whether a newer consolidated version exists.*"not_reported"/);
  });
});
