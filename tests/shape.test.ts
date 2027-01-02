import { describe, expect, it } from 'vitest';

import { consolidatedBaseOf, creditNotice, shapeContent, shapeDocument, shapeMetadata, shapeSearch, shapeCaseLaw } from '../src/shape.js';

describe('consolidatedBaseOf', () => {
  it('derives the base act and date', () => {
    expect(consolidatedBaseOf('02016R0679-20160504')).toEqual({ base: '32016R0679', date: '2016-05-04' });
    expect(consolidatedBaseOf('02019D0003(01)-20210101')).toEqual({ base: '32019D0003(01)', date: '2021-01-01' });
    expect(consolidatedBaseOf('32016R0679')).toBeNull();
    expect(consolidatedBaseOf(undefined)).toBeNull();
  });
});

describe('shapeContent', () => {
  const judgment = {
    articles: [],
    recitals: [],
    paragraphs: Array.from({ length: 120 }, (_, i) => ({ number: i + 1, text: 'g'.repeat(600) })),
    fullText: 'dup',
  };

  it('judgments page through paragraphs, not fullText', () => {
    const r = shapeContent(judgment, { view: 'auto', maxChars: 20_000 });
    expect(r.content).toMatchObject({ paragraphCount: 120 });
    expect(r.note).toMatch(/Outline only/);

    const full = shapeContent(judgment, { view: 'full', maxChars: 20_000 });
    const got = (full.content!.paragraphs as unknown[]).length;
    expect(got).toBeGreaterThan(20);
    expect(got).toBeLessThan(120);
    expect(full.content).not.toHaveProperty('fullText');
    expect(full.note).toMatch(new RegExp(`offset=${got}`));
    expect(full.note).toMatch(/paragraph \d+ … paragraph 120/);
  });

  it('a document with only fullText is served from fullText', () => {
    const r = shapeContent({ fullText: 'a\n\nb\n\nc', articles: [] }, { view: 'auto', maxChars: 10_000 });
    expect(r.content).toEqual({ fullText: 'a\n\nb\n\nc' });
  });

  it('N5: a single item longer than the budget is split into parts that offset can page through', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'); // ~44k chars
    const doc = { annexes: [{ title: 'Annex I', content: big }] };
    const first = shapeContent(doc, { view: 'full', maxChars: 5000 });
    const a1 = (first.content!.annexes as Array<{ content: string; part: string }>)[0];
    expect(a1.content.length).toBeLessThanOrEqual(5000);
    expect(a1.part).toMatch(/^1\/\d+$/);
    const m = /offset=(\d+)/.exec(first.note!);
    expect(m).not.toBeNull();
    // Page to the very end: the last part is reachable.
    let off = Number(m![1]);
    let last: { content: string; part: string } | undefined;
    for (let guard = 0; guard < 50; guard++) {
      const r = shapeContent(doc, { view: 'full', maxChars: 5000, offset: off });
      const list = r.content!.annexes as Array<{ content: string; part: string }>;
      last = list[list.length - 1];
      const n = /offset=(\d+)/.exec(r.note ?? '');
      if (!n) break;
      off = Number(n[1]);
    }
    expect(last!.content).toContain('line 4999');
  });

  it('N5: a fullText without blank lines is paged, not clipped', () => {
    const r = shapeContent({ fullText: 'w '.repeat(30_000) }, { view: 'full', maxChars: 10_000 });
    expect(r.note).toMatch(/offset=1/);
    expect(r.note).not.toMatch(/was cut/);
  });

  it('N4: the outline hint only suggests parts the document has', () => {
    const judgment = shapeContent({ paragraphs: Array.from({ length: 200 }, (_, i) => ({ number: i + 1, text: 'p'.repeat(500) })) }, { maxChars: 5000 });
    expect(judgment.note).toMatch(/include \["paragraphs"\]/);
    expect(judgment.note).not.toMatch(/articleId/);
    const textOnly = shapeContent({ fullText: 'x'.repeat(50_000) }, { maxChars: 5000 });
    expect(textOnly.note).toMatch(/include \["fullText"\]/);
  });

  it('N4: the outline article list is bounded by maxChars and paged by offset', () => {
    const content = { articles: Array.from({ length: 600 }, (_, i) => ({ id: `art_${i + 1}`, number: `Article ${i + 1}`, title: `A rather long article title number ${i + 1}`, content: 'c'.repeat(300) })) };
    const r = shapeContent(content, { view: 'outline', maxChars: 10_000 });
    expect(JSON.stringify(r.content).length).toBeLessThanOrEqual(10_000);
    const listed = (r.content!.articles as unknown[]).length;
    expect(listed).toBeLessThan(600);
    expect(r.content!.articleCount).toBe(600);
    expect(r.note).toMatch(new RegExp(`offset=${listed}`));
    const next = shapeContent(content, { view: 'outline', maxChars: 10_000, offset: listed });
    expect((next.content!.articles as Array<{ id: string }>)[0].id).toBe(`art_${listed + 1}`);
  });

  it('explicit outline view stays an outline even with include', () => {
    const r = shapeContent({ articles: [{ id: 'art_1', content: 'a' }] }, { view: 'outline', maxChars: 5000, include: ['articles'] });
    expect(r.note).toMatch(/Outline only/);
  });

  it('explicit include selects parts', () => {
    const r = shapeContent({ articles: [{ id: 'art_1', content: 'a' }], annexes: [{ title: 'I', content: 'b' }] }, { view: 'auto', maxChars: 5000, include: ['annexes'] });
    expect(r.content).toEqual({ annexes: [{ title: 'I', content: 'b' }] });
  });
});

describe('shapeMetadata', () => {
  it('keeps the legacy date only without an ISO twin, caps keywords', () => {
    const m = shapeMetadata({ celexNumber: '31995L0046', dateOfDocument: '24/10/1995', keywords: Array(40).fill('k') });
    expect(m).toMatchObject({ celex: '31995L0046', dateOfDocument: '24/10/1995' });
    expect((m.keywords as unknown[]).length).toBe(20);
  });
});

describe('creditNotice', () => {
  it('only fires when the pool is nearly empty', () => {
    expect(creditNotice({ credits: { remaining: 400, limit: 500 } })).toBeUndefined();
    expect(creditNotice({ credits: { remaining: 40, limit: 500 } })).toMatch(/40 of 500/);
    expect(creditNotice({ credits: { remaining: 2000, limit: 150_000 } })).toMatch(/2000 of 150000/);
    expect(creditNotice({})).toBeUndefined();
  });
});

describe('the ruling of a judgment (operativePart)', () => {
  const ruling = 'On those grounds, the Court hereby rules: 1. Article 82(1) must be interpreted as …';
  const grounds = Array.from({ length: 60 }, (_, i) => ({ number: i + 1, text: 'g'.repeat(600) }));
  const doc = { paragraphs: grounds, operativePart: ruling, fullText: 'dup' };

  it('comes with the whole judgment', () => {
    const r = shapeContent(doc, { maxChars: 100_000 });
    expect(r.content!.operativePart).toBe(ruling);
    expect(r.content!.paragraphs).toHaveLength(60);
    expect(r.note).toBeUndefined();
  });

  it('is not hidden by an outline or a cut', () => {
    const outline = shapeContent(doc, { maxChars: 5000 });
    expect(outline.content).toMatchObject({ operativePart: ruling, paragraphCount: 60 });
    const cut = shapeContent(doc, { maxChars: 5000, include: ['paragraphs'] });
    expect(cut.content!.operativePart).toBe(ruling);
    expect(JSON.stringify(cut.content).length).toBeLessThan(5500);
    expect(cut.note).toMatch(/Truncated/);
  });

  it('does not shift offset, and later pages say where it is', () => {
    const first = shapeContent(doc, { maxChars: 5000, include: ['paragraphs'] });
    const n = (first.content!.paragraphs as unknown[]).length;
    expect(first.note).toContain(`offset=${n}.`);
    const next = shapeContent(doc, { maxChars: 5000, include: ['paragraphs'], offset: n });
    expect((next.content!.paragraphs as { number: number }[])[0].number).toBe(n + 1);
    expect(next.content).not.toHaveProperty('operativePart');
    expect(next.note).toMatch(/ruling \(operativePart\) is on the page without offset/);
  });

  it('can be read alone, page by page when it is long', () => {
    expect(shapeContent(doc, { maxChars: 5000, include: ['operativePart'] })).toEqual({ content: { operativePart: ruling }, note: undefined });
    const long = { paragraphs: grounds, operativePart: 'word '.repeat(3000).trim() };
    const cut = shapeContent(long, { maxChars: 5000, include: ['paragraphs'] });
    expect((cut.content!.operativePart as string).length).toBeLessThanOrEqual(2500);
    expect(cut.content!.paragraphs).not.toHaveLength(0);
    expect(cut.note).toMatch(/is cut: \d+ more characters/);
    let got = '';
    for (let offset = 0; offset < 10; offset++) {
      const page = shapeContent(long, { maxChars: 5000, include: ['operativePart'], offset });
      if (!page.content!.operativePart) break;
      got += `${got ? ' ' : ''}${page.content!.operativePart}`;
    }
    expect(got).toBe(long.operativePart);
  });

  it('stays out of parts that were not about the grounds', () => {
    expect(shapeContent(doc, { maxChars: 5000, include: ['fullText'] }).content).toEqual({ fullText: 'dup' });
  });

  it('says so when a judgment has none, and only then', () => {
    const read = (celex: string, content: object, include?: string[]) => shapeDocument({ celex, content }, {}, { maxChars: 100_000, include }).note;
    expect(read('61962CJ0026', { paragraphs: grounds })).toMatch(/no separate ruling/);
    expect(read('61962CJ0026', { paragraphs: grounds, operativePart: ruling })).toBeUndefined();
    expect(read('62021CC0300', { paragraphs: grounds })).toBeUndefined();
    expect(read('52020DC0001', { paragraphs: grounds })).toBeUndefined();
    expect(read('61962CJ0026', { paragraphs: grounds }, ['metadata'])).toBeUndefined();
  });
});

describe('shapeSearch', () => {
  it('leaves out rows without any field', () => {
    const r = shapeSearch({ body: { totalResults: 2, results: [{}, { celex: '32016R0679' }] }, headers: {} } as never);
    expect(r).toMatchObject({ resultCount: 1, results: [{ celex: '32016R0679' }] });
  });
});

describe('fields of API 4.2.0', () => {
  it('an Opinion of the Court is not the case with the same number', () => {
    const body = { results: [{ metadata: { celex_id: '62017CJ0001' }, score: 0.9 }, { metadata: { celex_id: '62017CV0001' }, score: 0.8 }, { metadata: { celex_id: '62017CC0001' }, score: 0.7 }] };
    const r = shapeCaseLaw({ status: 200, headers: {}, body } as never) as { results: Array<{ celex: string; sameCase?: Array<{ celex: string }> }> };
    expect(r.results.map((x) => x.celex)).toEqual(['62017CJ0001', '62017CV0001']);
    expect(r.results[0].sameCase?.map((x) => x.celex)).toEqual(['62017CC0001']);
  });

  it('a later outline page is the article list alone, so it holds more of it', () => {
    const content = {
      sections: Array.from({ length: 40 }, (_, i) => ({ type: 'chapter', number: `CHAPTER ${i}`, title: 'A chapter title of some length' })),
      articles: Array.from({ length: 60 }, (_, i) => ({ id: `art_${i + 1}`, number: `Article ${i + 1}`, title: 'Scope', content: 'x' })),
    };
    const first = shapeContent(content, { view: 'outline', maxChars: 3000 }).content as Record<string, unknown[]>;
    const later = shapeContent(content, { view: 'outline', maxChars: 3000, offset: first.articles?.length }).content as Record<string, unknown[]>;
    expect(first.sections).toHaveLength(40);
    expect(later.sections).toBeUndefined();
    expect(later.articles?.length).toBeGreaterThan(20);
  });

  it('passes on withdrawal, amendments to come and the legend of a consolidated text', () => {
    const doc = {
      celex: '52022PC0496', withdrawal: { withdrawnBy: '52025XC05423', date: '2025-10-06' },
      pendingAmendments: [{ celex: '32026R2835', date: '2027-01-18' }], changeMarkers: [{ marker: 'M1', celex: '32019L0771', title: 'x' }],
    };
    expect(shapeMetadata(doc)).toMatchObject({ withdrawal: doc.withdrawal, pendingAmendments: doc.pendingAmendments, changeMarkers: doc.changeMarkers });
  });

  it('says how a search matched', () => {
    const r = shapeSearch({ status: 200, headers: {}, body: { matched: 'all-words', matchedLanguage: 'en', results: [{ celex: '32024R1309', matchedActName: true }] } } as never);
    expect(r).toMatchObject({ matched: 'all-words', matchedLanguage: 'en', results: [{ celex: '32024R1309', matchedActName: true }] });
  });
});
