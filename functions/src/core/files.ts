// The file register: every place in Cloud Storage the app writes a file, and the record that owns each file there
// (docs/ARCHITECTURE.md §5, Stored files). Every file the functions save goes through `saveFile` (core/storage.ts),
// which refuses a path this register does not know, and test/unit/files.test.ts fails when storage.rules or the code
// names a place that is not here. Master control → Leftover files and the leftover-files script
// (platform/leftovers.ts) use it to find files no record owns any more: a record deleted, a picture replaced, an
// upload whose change never committed.
//
// Names only, no imports from the domains (the core never imports a module, docs/MODULES.md): an owner is a document
// path and the field that holds the file's path, or, for the website's pictures, the website's own collections.

/** The website's collections, each item's draft and live copy: a picture is in use while any of them shows it. */
export const SITE_COLLECTIONS = ['siteContent', 'siteBranches', 'sitePosts', 'sitePromotions', 'siteJobs', 'siteTestimonials'] as const;

/** Who owns a file: a document whose `field` holds the file's path, or any item of the website that shows it. */
export type FileOwner = { doc: string; field: string } | { shownOn: readonly string[] };

export interface FileArea {
  /**
   * Where its files go: literal folders, then `{name}` parts, the last one `{file}` (the file's own name; `{fileId}`
   * in an owner's path is that name without its extension, `{filePrefix}` the name up to its first "-").
   */
  pattern: string;
  /** Whether anyone may read the files without signing in (storage.rules lets them; everything else is closed). */
  public: boolean;
  /**
   * Written by the browser itself, straight to Storage (a large file, resumable): storage.rules lets someone create
   * the one file the server opened a slot for, and the server records it only after checking it (D160). Every other
   * area is written by the functions alone (`saveFile`).
   */
  browserUpload?: true;
  /**
   * No longer written (its files came another way before, and the place is kept so the leftover-files tools can still
   * name their records): the print kit's files sent with a command before they went straight to Storage (D160).
   */
  retired?: true;
  owner: FileOwner;
}

export const FILE_AREAS = {
  /** Book covers, public catalogue artwork (catalogue/covers.ts). */
  cover: { pattern: 'covers/{bookId}/{file}', public: true, owner: { doc: 'books/{bookId}', field: 'coverPath' } },
  /** Pictures on the website (site/admin.ts `site-uploadImage`), shown by their address in the items' content. */
  siteImage: { pattern: 'site/{month}/{file}', public: false, owner: { shownOn: SITE_COLLECTIONS } },
  /** CVs sent with the website's job form (site/inbox.ts). */
  cv: { pattern: 'submissions/{submissionId}/{file}', public: false, owner: { doc: 'siteSubmissions/{submissionId}', field: 'resume.path' } },
  /** A candidate's CV kept with their application (hiring/applications.ts): uploaded by staff, or copied from the website's job form. */
  applicationCv: { pattern: 'hiring/{orgId}/{applicationId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/jobApplications/{applicationId}', field: 'cv.path' } },
  /** Employees' documents and the letters issued to them, each kept as one of their documents (hr/documents.ts, hr/offers.ts). */
  hrFile: { pattern: 'hr/{orgId}/{employeeId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/employees/{employeeId}/documents/{fileId}', field: 'storagePath' } },
  /**
   * What a new joiner uploads on a joining link, before HR accepts it (hr/joining.ts, D144): one record each under the
   * link. Copied onto the employee's file on acceptance, then deleted.
   */
  joiningFile: { pattern: 'joining/{orgId}/{linkId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/joiningLinks/{linkId}/files/{fileId}', field: 'path' } },
  /** Staff photos (hr/employeePrivate.ts). */
  employeePhoto: { pattern: 'employee-photos/{orgId}/{employeeId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/employees/{employeeId}', field: 'photoPath' } },
  /** Receipts of petty cash spends, a photo or PDF each (cashbook/petty.ts). */
  cashReceipt: { pattern: 'cash/{orgId}/{entryId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/cashEntries/{entryId}', field: 'receipt.path' } },
  /** The bills and payment records added to a petty cash spend after its first receipt, each its own record (cashbook/files.ts). */
  cashSpendFile: { pattern: 'cash-files/{orgId}/{entryId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/cashEntries/{entryId}/files/{fileId}', field: 'path' } },
  /** The bills and payment records kept with a staff petty cash spend, each its own record (staffcash/files.ts). */
  staffCashFile: { pattern: 'staff-cash/{orgId}/{entryId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/staffCashEntries/{entryId}/files/{fileId}', field: 'path' } },
  /** The bill or receipt of an expense, a photo or PDF (expenses/expenses.ts). */
  expenseFile: { pattern: 'expenses/{orgId}/{expenseId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/expenses/{expenseId}', field: 'attachment.path' } },
  /** A vendor's documents: a cancelled cheque or passbook page, its PAN card, its GST certificate (purchasing/vendors.ts), one record each under the vendor. */
  vendorDocument: { pattern: 'vendors/{orgId}/{vendorId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/vendors/{vendorId}/files/{fileId}', field: 'path' } },
  /** A purchase order as the PDF last sent to its vendor by email (purchasing/send.ts), made again on each send. */
  purchaseOrderPdf: { pattern: 'purchasing/{orgId}/{orderId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/purchaseOrders/{orderId}', field: 'pdf.path' } },
  /** A member's payment receipt as the PDF emailed to them (billing/receipts.ts), made once when the email is queued. */
  receiptPdf: { pattern: 'receipts/{orgId}/{paymentId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/payments/{paymentId}', field: 'receiptPdfPath' } },
  /** Photos of an upkeep task: the problem reported and the finished work (upkeep/tasks.ts), one record each under the task. */
  upkeepPhoto: { pattern: 'upkeep/{orgId}/{taskId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/upkeepTasks/{taskId}/photos/{fileId}', field: 'path' } },
  /** Photos taken while filling a branch checklist (checklists/runs.ts), one record each under the run. */
  checklistPhoto: { pattern: 'checklists/{orgId}/{runId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/checklistRuns/{runId}/photos/{fileId}', field: 'path' } },
  /** A policy circular's PDF (circulars/circulars.ts): the version in force; a replaced one's goes when it is replaced. */
  circularPdf: { pattern: 'circulars/{orgId}/{circularId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/circulars/{circularId}', field: 'pdf.path' } },
  /** An asset's documents: its invoice, warranty card and others (assets/documents.ts), one record each under the asset. */
  assetFile: { pattern: 'assets/{orgId}/{assetId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/assets/{assetId}/attachments/{fileId}', field: 'path' } },
  /** A member letter or certificate as the PDF emailed to the member (memberLetters/letters.ts `finishLetter`), made once when the email is queued. */
  memberLetterPdf: { pattern: 'member-letters/{orgId}/{letterId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/memberLetters/{letterId}', field: 'pdfPath' } },
  /**
   * Event photos, made smaller in the browser before upload (albums/photos.ts). Read through the Firebase Storage API by
   * someone signed in with a pass the server gave them for the album (albums/passes.ts, storage.rules): never public.
   */
  albumPhoto: { pattern: 'albums/{orgId}/{albumId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/albumPhotos/{fileId}', field: 'path' } },
  /** The small copy of each event photo, for the album's grid; kept when an old album is archived (albums/photos.ts). */
  albumThumb: { pattern: 'album-thumbs/{orgId}/{albumId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/albumPhotos/{fileId}', field: 'thumbPath' } },
  /** Photos and files kept with an incident, each its own record beside the incident (incidents/files.ts). */
  incidentFile: { pattern: 'incidents/{orgId}/{incidentId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/incidentFiles/{fileId}', field: 'path' } },
  /**
   * Head office's print and brand kit: a version's print-ready file as it was sent with the command before files went
   * straight to Storage (D84; named `{versionId}-{random}.{ext}`, so its record is the version the name starts with).
   */
  printKitFile: { pattern: 'printkit/{itemId}/{file}', public: false, retired: true, owner: { doc: 'printKitItems/{itemId}/versions/{filePrefix}', field: 'path' } },
  /**
   * A print & brand kit file (the print PDF or picture, the CorelDRAW or Illustrator file) uploaded by the browser
   * straight to Storage into a slot the server opened (printkit/uploads.ts, D160). Its record is the slot, which holds
   * the path only once the file was checked and kept; a slot never kept leaves a leftover. Read with a pass.
   */
  printKitUpload: { pattern: 'printkit-files/{slotId}/{file}', public: false, browserUpload: true, owner: { doc: 'printKitFiles/{slotId}', field: 'path' } },
  /** The preview picture of a print file's first page, made after it was kept (printkit/thumbs.ts). */
  printKitThumb: { pattern: 'printkit-thumbs/{slotId}/{file}', public: false, owner: { doc: 'printKitFiles/{slotId}', field: 'thumb.path' } },
  /**
   * A photo taken by a check-in kiosk at a card scan, where the branch asks for one (hr/kioskScans.ts): deleted after 40
   * days by the kiosks' job (docs/DECISIONS.md D140). Read only through `kiosk-scanPhoto`.
   */
  kioskScanPhoto: { pattern: 'kiosk-photos/{orgId}/{scanId}/{file}', public: false, owner: { doc: 'orgs/{orgId}/kioskScans/{scanId}', field: 'photo.path' } },
  /** Organization logos (organization/branding.ts). */
  logo: { pattern: 'branding/{orgId}/{file}', public: false, owner: { doc: 'orgs/{orgId}', field: 'branding.logoPath' } },
} as const satisfies Record<string, FileArea>;

export type FileAreaKey = keyof typeof FILE_AREAS;
export const FILE_AREA_KEYS = Object.keys(FILE_AREAS) as FileAreaKey[];
export const isFileAreaKey = (k: unknown): k is FileAreaKey => typeof k === 'string' && Object.hasOwn(FILE_AREAS, k);

/** A part of a path: an id, a month, a file name. Never empty, never `.` or `..`, nothing that could start a new folder. */
const SAFE_PART = /^[\w.-]{1,160}$/;
const safePart = (s: string) => SAFE_PART.test(s) && s !== '.' && s !== '..';

const partsOf = (pattern: string) => pattern.split('/');
const nameOf = (part: string) => (part.startsWith('{') && part.endsWith('}') ? part.slice(1, -1) : null);

/** The folder every file of an area is under ("covers/"), for listing them. */
export const areaFolder = (area: FileAreaKey) => `${partsOf(FILE_AREAS[area].pattern)[0]}/`;

type ParamsOf<P extends string> = P extends `${string}{${infer N}}${infer Rest}` ? { [K in N | keyof ParamsOf<Rest>]: string } : Record<never, string>;
export type FileParams<A extends FileAreaKey> = ParamsOf<(typeof FILE_AREAS)[A]['pattern']>;

/** The path of a new file in `area`, from its parts; throws on a part that could leave its folder (a bug, never an input). */
export function filePath<A extends FileAreaKey>(area: A, params: FileParams<A>): string {
  const values = params as Record<string, string>;
  return partsOf(FILE_AREAS[area].pattern)
    .map((part) => {
      const name = nameOf(part);
      if (name === null) return part;
      const value = values[name];
      if (typeof value !== 'string' || !safePart(value)) throw new Error(`filePath(${area}): ${name} is not a safe path part`);
      return value;
    })
    .join('/');
}

/** Where a stored file belongs: its area and the parts of its path, or null for a path no area knows. */
export interface FilePlace {
  area: FileAreaKey;
  params: Record<string, string>;
}

export function fileAreaOf(path: string): FilePlace | null {
  const parts = path.split('/');
  for (const area of FILE_AREA_KEYS) {
    const pattern = partsOf(FILE_AREAS[area].pattern);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = pattern.every((p, i) => {
      const name = nameOf(p);
      if (name === null) return p === parts[i];
      if (!safePart(parts[i])) return false;
      params[name] = parts[i];
      return true;
    });
    if (fits) return { area, params };
  }
  return null;
}

/** The file's name without its extension (`{fileId}` in an owner's path). */
const fileIdOf = (file: string) => (file.lastIndexOf('.') > 0 ? file.slice(0, file.lastIndexOf('.')) : file);
/** The file's name up to its first "-" (`{filePrefix}`: the record id a name such as `{versionId}-{random}.pdf` starts with). */
const filePrefixOf = (file: string) => fileIdOf(file).split('-')[0];

/** Who owns the file at a place: the document (its path filled in) and field, or the website's collections. */
export function ownerOf(place: FilePlace): FileOwner {
  const owner: FileOwner = FILE_AREAS[place.area].owner;
  if ('shownOn' in owner) return owner;
  const values: Record<string, string> = { ...place.params, fileId: fileIdOf(place.params.file ?? ''), filePrefix: filePrefixOf(place.params.file ?? '') };
  const doc = partsOf(owner.doc)
    .map((part) => {
      const name = nameOf(part);
      return name === null ? part : values[name];
    })
    .join('/');
  return { doc, field: owner.field };
}

/** A value at a dotted field of a record's data ("branding.logoPath"). */
function valueAt(data: Record<string, unknown> | undefined, field: string): unknown {
  let v: unknown = data;
  for (const key of field.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
  return v;
}

/** Whether a record's data holds the file at `path` in `field`. */
export const holdsFile = (data: Record<string, unknown> | undefined, field: string, path: string) => valueAt(data, field) === path;

/**
 * Whether a website item shows the picture at `path`: its address (a download URL, which carries the path
 * URL-encoded) or the path itself appears anywhere in the item, draft or live.
 */
export function showsFile(text: string, path: string): boolean {
  return text.includes(encodeURIComponent(path)) || text.includes(path);
}
