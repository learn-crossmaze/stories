import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { FILE_AREA_KEYS, FILE_AREAS, fileAreaOf, filePath, holdsFile, ownerOf, showsFile } from '../../src/core/files.js';
import { saveFile } from '../../src/core/storage.js';
import { storageFiles } from '../../src/platform/leftovers.js';

// The file register (core/files.ts): every place the app writes a file is in it, with the record that owns the file.
// These tests read storage.rules and the functions' source, so a new place written without a line in the register
// fails here, not in production when the leftover-files tools meet a file they can't place.
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const RULES = fileURLToPath(new URL('../../../firebase/storage.rules', import.meta.url));

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

/** A path pattern with its part names left out: `covers/{bookId}/{file}` and `covers/{id}/{name}` are the same place. */
const shape = (pattern: string) => pattern.replace(/\{[^}]*\}/g, '{}');

/** The `match /…` paths inside storage.rules' bucket block, as patterns (`{allPaths=**}`, the default deny, left out). */
function rulesMatches(text: string): { pattern: string; publicRead: boolean; browserCreate: boolean }[] {
  const out: { pattern: string; publicRead: boolean; browserCreate: boolean }[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const m = /^\s*match \/([^\s{]\S*) \{/.exec(line);
    if (!m || m[1].startsWith('b/') || m[1].includes('=**')) return;
    // The rule's own lines, up to its closing brace.
    const body: string[] = [];
    for (let k = i + 1; k < lines.length && !/^\s*\}/.test(lines[k]); k++) body.push(lines[k]);
    out.push({
      pattern: m[1],
      publicRead: body.some((b) => /allow read: if true;/.test(b)),
      browserCreate: body.some((b) => /allow (?:create|write)\b/.test(b) && !/allow (?:create|write)[^:]*: if false;/.test(b)),
    });
  });
  return out;
}

interface Write {
  where: string;
  /** What the path argument is: a `filePath(...)` call, or how it was written instead. */
  path: string;
  area: string | null;
}

/** Every `saveFile(path, …)` and `storeNew(path, …)` call in functions/src, and what builds its path. */
function writes(): { writes: Write[]; raw: string[] } {
  const out: Write[] = [];
  const raw: string[] = [];
  for (const file of files(SRC)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const at = (node: ts.Node) => `${relative(SRC, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    /** What each `const x = …` in the file is set to, for a path passed by name. */
    const consts = new Map<string, ts.Expression>();
    const collect = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) consts.set(node.name.text, node.initializer);
      ts.forEachChild(node, collect);
    };
    collect(source);
    const areaOf = (e: ts.Expression | undefined): string | null => {
      if (e && ts.isIdentifier(e) && consts.has(e.text)) return areaOf(consts.get(e.text));
      if (e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'filePath') {
        const [area] = e.arguments;
        return area && ts.isStringLiteral(area) ? area.text : null;
      }
      return null;
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const fn = ts.isIdentifier(callee) ? callee.text : null;
        if (fn === 'saveFile' || fn === 'storeNew') {
          const [arg] = node.arguments;
          out.push({ where: at(node), path: arg ? arg.getText(source) : '', area: areaOf(arg) });
        }
        // Writing to Storage any other way: a file's save, upload, stream, copy or move. pdf-lib's `pdf.save()` takes
        // nothing and writes nothing anywhere.
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
        const storageWrite = method !== null && ['save', 'upload', 'createWriteStream', 'copy', 'move', 'rename'].includes(method) && node.arguments.length > 0;
        if (storageWrite && !file.endsWith(join('core', 'storage.ts'))) raw.push(`${at(node)} .${method}(…)`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // The definitions themselves pass their own parameter on.
  return { writes: out.filter((w) => !(w.where.startsWith('hr/staged.ts') && w.path === 'path')), raw };
}

describe('the file register', () => {
  it('builds every place from its parts and reads it back', () => {
    const samples: Record<string, Record<string, string>> = {
      cover: { bookId: 'b1', file: 'req.jpg' },
      siteImage: { month: '2026-12', file: 'req.webp' },
      cv: { submissionId: 's1', file: 'resume.pdf' },
      hrFile: { orgId: 'o1', employeeId: 'e1', file: 'd1.pdf' },
      employeePhoto: { orgId: 'o1', employeeId: 'e1', file: 'p.png' },
      logo: { orgId: 'o1', file: 'l.png' },
      // 2026-12-18: petty cash receipts and expense bills.
      cashReceipt: { orgId: 'o1', entryId: 'c1', file: 'receipt.jpg' },
      // 2026-12-19: a candidate's CV kept with their application (hiring/applications.ts, D66).
      applicationCv: { orgId: 'o1', applicationId: 'a1', file: 'cv.pdf' },
      expenseFile: { orgId: 'o1', expenseId: 'x1', file: 'bill-1.pdf' },
      // 2026-12-19: a purchase order's PDF, as emailed to its vendor.
      purchaseOrderPdf: { orgId: 'o1', orderId: 'po1', file: 'PO-2026-00001.pdf' },
      // 2026-12-19: a member's payment receipt, as emailed to them.
      receiptPdf: { orgId: 'o1', paymentId: 'pay1', file: 'Receipt-CEN-R2627-00001.pdf' },
      // 2026-12-19: upkeep and checklist photos, a circular's PDF and an asset's documents (docs/BRANCH_OPS.md).
      upkeepPhoto: { orgId: 'o1', taskId: 't1', file: 'p-1.jpg' },
      checklistPhoto: { orgId: 'o1', runId: 's1__2026-12-19', file: 'p-1.jpg' },
      circularPdf: { orgId: 'o1', circularId: 'c1', file: 'circular-1.pdf' },
      assetFile: { orgId: 'o1', assetId: 'a1', file: 'd-1.pdf' },
      // 2026-12-19: a member letter or certificate, as emailed to the member.
      memberLetterPdf: { orgId: 'o1', letterId: 'l1', file: 'DOC-2026-00001.pdf' },
      // 2026-12-19: an event album's photos and their small copies (albums/photos.ts), read only with a pass.
      albumPhoto: { orgId: 'o1', albumId: 'a1', file: 'p1.jpg' },
      albumThumb: { orgId: 'o1', albumId: 'a1', file: 'p1.jpg' },
      // 2026-12-20: an incident's photos and files (incidents/files.ts) and the print kit's files (printkit/items.ts).
      incidentFile: { orgId: 'o1', incidentId: 'i1', file: 'f1.jpg' },
      printKitFile: { itemId: 'k1', file: 'v1.pdf' },
      // 2026-12-24: the print & brand kit's files uploaded by the browser into a slot, and their previews (D160).
      printKitUpload: { slotId: 's1', file: 'print.pdf' },
      printKitThumb: { slotId: 's1', file: 'preview.webp' },
      // 2026-12-22: a vendor's documents (cheque, PAN, GST certificate), read only through vendors-document.
      vendorDocument: { orgId: 'o1', vendorId: 'v1', file: 'd1.pdf' },
      // 2026-12-22: more files on a petty cash spend, and a staff petty cash spend's bills (docs/STAFF_CASH.md).
      cashSpendFile: { orgId: 'o1', entryId: 'c1', file: 'f1.pdf' },
      staffCashFile: { orgId: 'o1', entryId: 's1', file: 'f1.jpg' },
      // 2026-12-22: a photo a check-in kiosk took at a card scan, kept 40 days (hr/kioskScans.ts).
      kioskScanPhoto: { orgId: 'o1', scanId: 'k1_scan-0001', file: 'photo.jpg' },
      // 2026-12-24: what a new joiner uploads on their joining link, until HR decides (hr/joiningPublic.ts, D144).
      joiningFile: { orgId: 'o1', linkId: 'j1', file: 'photo-1.png' },
    };
    expect(Object.keys(samples).sort()).toEqual([...FILE_AREA_KEYS].sort());
    for (const area of FILE_AREA_KEYS) {
      const path = filePath(area, samples[area] as never);
      expect(fileAreaOf(path)).toEqual({ area, params: samples[area] });
    }
    expect(filePath('hrFile', { orgId: 'o1', employeeId: 'e1', file: 'd1.pdf' })).toBe('hr/o1/e1/d1.pdf');
  });

  it('never builds a path that leaves its folder, and places nothing it does not know', () => {
    expect(() => filePath('cover', { bookId: '../x', file: 'a.jpg' })).toThrow(/not a safe path part/);
    expect(() => filePath('logo', { orgId: 'o1', file: '..' })).toThrow(/not a safe path part/);
    expect(() => filePath('logo', { orgId: '', file: 'a.png' })).toThrow(/not a safe path part/);
    for (const path of ['covers/b1', 'covers/b1/x/y.jpg', 'elsewhere/a.jpg', 'hr/o1/e1', 'branding/o1/../x', '']) expect(fileAreaOf(path)).toBeNull();
  });

  it('names each file’s owner', () => {
    expect(ownerOf(fileAreaOf('hr/o1/e1/d1.pdf')!)).toEqual({ doc: 'orgs/o1/employees/e1/documents/d1', field: 'storagePath' });
    expect(ownerOf(fileAreaOf('employee-photos/o1/e1/p.png')!)).toEqual({ doc: 'orgs/o1/employees/e1', field: 'photoPath' });
    expect(ownerOf(fileAreaOf('branding/o1/l.png')!)).toEqual({ doc: 'orgs/o1', field: 'branding.logoPath' });
    expect(ownerOf(fileAreaOf('covers/b1/r.jpg')!)).toEqual({ doc: 'books/b1', field: 'coverPath' });
    expect(ownerOf(fileAreaOf('submissions/s1/resume.pdf')!)).toEqual({ doc: 'siteSubmissions/s1', field: 'resume.path' });
    expect(ownerOf(fileAreaOf('site/2026-12/r.jpg')!)).toEqual({ shownOn: expect.arrayContaining(['sitePosts', 'siteContent']) });
    // 2026-12-24: a print kit file sent before D160 is named after its version; one uploaded since, its slot owns it.
    expect(ownerOf(fileAreaOf('printkit/k1/v3-a1b2c3.pdf')!)).toEqual({ doc: 'printKitItems/k1/versions/v3', field: 'path' });
    expect(ownerOf(fileAreaOf('printkit-files/s1/source.cdr')!)).toEqual({ doc: 'printKitFiles/s1', field: 'path' });
    expect(ownerOf(fileAreaOf('printkit-thumbs/s1/preview.webp')!)).toEqual({ doc: 'printKitFiles/s1', field: 'thumb.path' });
    expect(holdsFile({ branding: { logoPath: 'branding/o1/l.png' } }, 'branding.logoPath', 'branding/o1/l.png')).toBe(true);
    expect(holdsFile({ branding: null }, 'branding.logoPath', 'branding/o1/l.png')).toBe(false);
    const url = `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent('site/2026-12/r.jpg')}?alt=media&token=t`;
    expect(showsFile(JSON.stringify({ draft: { cover: { url } } }), 'site/2026-12/r.jpg')).toBe(true);
    expect(showsFile(JSON.stringify({ draft: { cover: null } }), 'site/2026-12/r.jpg')).toBe(false);
  });

  it('knows every place storage.rules names, and the rules open exactly the public places', () => {
    const rules = rulesMatches(readFileSync(RULES, 'utf8'));
    const known = new Map(FILE_AREA_KEYS.map((a) => [shape(FILE_AREAS[a].pattern), a]));
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.filter((r) => !known.has(shape(r.pattern))).map((r) => r.pattern)).toEqual([]);
    const publicInRules = rules.filter((r) => r.publicRead).map((r) => known.get(shape(r.pattern)));
    expect(publicInRules.sort()).toEqual(FILE_AREA_KEYS.filter((a) => FILE_AREAS[a].public).sort());
    // 2026-12-24: a browser may write only where the register says it uploads (D160), nowhere else.
    const writable = rules.filter((r) => r.browserCreate).map((r) => known.get(shape(r.pattern)));
    expect(writable.sort()).toEqual(FILE_AREA_KEYS.filter((a) => (FILE_AREAS[a] as { browserUpload?: true }).browserUpload).sort());
  });

  it('refuses to save a file anywhere the register doesn’t know, before reaching Storage', async () => {
    for (const path of ['elsewhere/a.txt', 'covers/b1', 'hr/o1/e1/x/y.pdf', 'branding/o1/../x.png']) {
      await expect(saveFile(path, Buffer.from('x'), { contentType: 'text/plain' }), path).rejects.toThrow(/not a place in the file register/);
    }
  });

  it('every file the functions save goes to a place in the register', () => {
    const found = writes();
    expect(found.writes.length).toBeGreaterThanOrEqual(6);
    expect(found.writes.filter((w) => w.area === null || !(FILE_AREA_KEYS as string[]).includes(w.area)).map((w) => `${w.where} ${w.path}`)).toEqual([]);
    // Every place is written by the functions, but those the browser uploads to (D160) and those no longer written.
    const byFunctions = FILE_AREA_KEYS.filter((a) => {
      const area = FILE_AREAS[a] as { browserUpload?: true; retired?: true };
      return !area.browserUpload && !area.retired;
    });
    expect(new Set(found.writes.map((w) => w.area))).toEqual(new Set(byFunctions));
    expect(found.raw).toEqual([]);
  });
});

describe('the leftover-files tools', () => {
  /** A stand-in bucket whose files answer after a moment; counts how many are asked about at once. */
  function slowBucket(fail: (path: string) => { code: number } | null) {
    const seen = { inFlight: 0, most: 0 };
    const bucket = {
      file: (path: string) => ({
        getMetadata: async () => {
          seen.most = Math.max(seen.most, ++seen.inFlight);
          await new Promise((resolve) => setTimeout(resolve, 1));
          seen.inFlight--;
          const error = fail(path);
          if (error) throw Object.assign(new Error(`Storage said ${error.code}`), error);
          return [{ size: '10', timeCreated: '2026-01-01T00:00:00Z' }];
        },
      }),
    };
    return { seen, store: storageFiles(bucket as never) };
  }

  it('asks Storage about a few files at a time, however many are looked at again, and leaves out those gone', async () => {
    const paths = Array.from({ length: 230 }, (_, i) => `covers/b${i}/${i % 10 === 0 ? 'gone' : 'cover'}.jpg`);
    const { seen, store } = slowBucket((path) => (path.endsWith('gone.jpg') ? { code: 404 } : null));
    const found = await store.stat(paths);
    expect(found).toHaveLength(207);
    expect(found[0]).toEqual({ path: 'covers/b1/cover.jpg', size: 10, created: '2026-01-01T00:00:00Z' });
    expect(seen.most).toBeGreaterThan(1);
    expect(seen.most).toBeLessThanOrEqual(50);
  });

  it('stops on any other answer from Storage', async () => {
    const { store } = slowBucket((path) => (path === 'covers/b3/cover.jpg' ? { code: 429 } : null));
    await expect(store.stat(['covers/b1/cover.jpg', 'covers/b3/cover.jpg'])).rejects.toThrow('Storage said 429');
  });
});
