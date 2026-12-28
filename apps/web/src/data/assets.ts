// The asset register (docs/BRANCH_OPS.md §4): each branch's assets with their tag, purchase, warranty and AMC dates
// and documents; handed to staff and taken back with their condition, moved between branches, repaired, disposed of;
// the assets someone holds, and the report. Server: functions/src/assets.
import { call, command } from './api';
import { uploadOf } from './cash';
import { fetchFile } from './files';

export const CATEGORIES = ['SCANNER', 'PC', 'PRINTER', 'BIKE', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CONDITIONS = ['GOOD', 'FAIR', 'POOR'] as const;
export type Condition = (typeof CONDITIONS)[number];
export const DOCUMENT_KINDS = ['INVOICE', 'WARRANTY', 'AMC', 'OTHER'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const STATUSES = ['IN_STORE', 'ASSIGNED', 'IN_REPAIR', 'DISPOSED'] as const;
export type AssetStatus = (typeof STATUSES)[number];
export const FILTERS = ['LIVE', 'IN_STORE', 'ASSIGNED', 'IN_REPAIR', 'DISPOSED', 'ALL'] as const;
export type AssetFilter = (typeof FILTERS)[number];
export type EventKind = 'ADDED' | 'EDITED' | 'HANDED_OUT' | 'RETURNED' | 'MOVED' | 'REPAIR_SENT' | 'REPAIR_BACK' | 'REPAIRED' | 'DISPOSED';

export interface Purchase {
  date: string | null;
  priceMinor: number | null;
  vendorId: string | null;
  vendorName: string;
  invoiceNumber: string;
}

export interface Asset {
  assetId: string;
  tag: string;
  name: string;
  category: Category;
  make: string;
  model: string;
  serial: string;
  branchId: string;
  status: AssetStatus;
  holder: { employeeId: string; uid: string | null; name: string; since: string } | null;
  purchase: Purchase;
  warrantyUntil: string | null;
  amcUntil: string | null;
  warrantyEndingSoon: boolean;
  amcEndingSoon: boolean;
  condition: Condition;
  notes: string;
  disposal: { on: string; reason: string; valueMinor: number | null; by: { uid: string; name: string } } | null;
  documentCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AssetEvent {
  eventId: string;
  kind: EventKind;
  name: string | null;
  condition: Condition | null;
  note: string;
  costMinor: number | null;
  fromBranchId: string | null;
  toBranchId: string | null;
  by: string;
  at: string | null;
}

export interface AssetDocument {
  documentId: string;
  kind: DocumentKind;
  fileName: string;
  contentType: string;
  size: number;
  by: string;
}

export interface AssetDetail {
  asset: Asset;
  events: AssetEvent[];
  documents: AssetDocument[];
  /** Still with someone who has left, written off by their exit checklist (may be disposed of without taking it back). */
  writtenOff: { name: string; note: string | null } | null;
  can: { edit: boolean; handOut: boolean; takeBack: boolean; move: boolean; sendForRepair: boolean; backFromRepair: boolean; logRepair: boolean; dispose: boolean; documents: boolean };
}

export interface HeldAsset {
  assetId: string;
  tag: string;
  name: string;
  category: Category;
  serial?: string;
  branchId?: string;
  since: string | null;
  condition?: Condition;
}

export interface AssetReport {
  today: string;
  rows: (Asset & { branchName: string })[];
  totals: { count: number; valueMinor: number; byStatus: Record<string, number>; byCategory: Record<string, number> };
  endingSoon: { assetId: string; tag: string; name: string; branchName: string; what: 'WARRANTY' | 'AMC'; until: string }[];
}

export interface AssetInput {
  name: string;
  category: Category;
  make: string;
  model: string;
  serial: string;
  purchase: Purchase;
  warrantyUntil: string | null;
  amcUntil: string | null;
  condition: Condition;
  notes: string;
}

/** `branchId` null: every branch's ("All branches", D181). */
export const listAssets = (orgId: string, branchId: string | null, status: AssetFilter) =>
  call<{ manager: boolean; assets: Asset[]; counts: { inStore: number; assigned: number; inRepair: number; endingSoon: number } }>('assets-list', { orgId, branchId, status });
export const getAsset = (orgId: string, assetId: string) => call<AssetDetail>('assets-get', { orgId, assetId });
export const assetsHeld = (orgId: string, employeeId: string) => call<{ assets: HeldAsset[] }>('assets-held', { orgId, holderId: employeeId }).then((r) => r.assets);
export const myAssets = (orgId: string) => call<{ assets: HeldAsset[] }>('assets-mine', { orgId }).then((r) => r.assets);
export const assetEmployees = (orgId: string, branchId: string) =>
  call<{ employees: { employeeId: string; name: string; code: string }[] }>('assets-employees', { orgId, branchId }).then((r) => r.employees);
export const assetVendors = (orgId: string, branchId: string) => call<{ vendors: { vendorId: string; name: string }[] }>('assets-vendors', { orgId, branchId }).then((r) => r.vendors);
/** One branch, or (null) every branch the caller sees assets at. */
export const assetReport = (orgId: string, branchId: string | null, disposed: boolean) => call<AssetReport>('assets-report', { orgId, branchId, disposed });
export const fetchAssetDocument = (orgId: string, assetId: string, documentId: string) => fetchFile('assets-document', { orgId, assetId, documentId });

export const saveAsset = (orgId: string, branchId: string, assetId: string | null, a: AssetInput) => command<{ assetId: string; tag: string }>('assets-save', { orgId, branchId, assetId, ...a });
export const handOutAsset = (orgId: string, assetId: string, employeeId: string, condition: Condition, note: string) => command('assets-handOut', { orgId, assetId, employeeId, condition, note });
export const takeBackAsset = (orgId: string, assetId: string, condition: Condition, note: string) => command('assets-return', { orgId, assetId, condition, note });
export const moveAsset = (orgId: string, assetId: string, toBranchId: string, note: string) => command('assets-move', { orgId, assetId, toBranchId, note });
export const repairAsset = (orgId: string, assetId: string, r: { step: 'SENT' | 'BACK' | 'FIXED'; note: string; costMinor: number | null; condition: Condition | null }) =>
  command('assets-repair', { orgId, assetId, ...r });
export const disposeAsset = (orgId: string, assetId: string, d: { on: string; reason: string; valueMinor: number | null }) => command('assets-dispose', { orgId, assetId, ...d });
export async function addAssetDocument(orgId: string, assetId: string, kind: DocumentKind, file: File) {
  return command('assets-addDocument', { orgId, assetId, kind, file: await uploadOf(file) });
}
export const removeAssetDocument = (orgId: string, assetId: string, documentId: string) => command('assets-removeDocument', { orgId, assetId, documentId });
