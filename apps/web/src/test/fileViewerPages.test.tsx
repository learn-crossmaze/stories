import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Employee } from '../data/hr';
import type { EmployeeDocument } from '../data/hrDocuments';
import { monthName, type Payslip } from '../data/payroll';
import type { Submission } from '../data/site';
import { paths } from '../paths';
import { ft } from '../strings/files';
import { ht } from '../strings/hr';
import { st } from '../strings/site';

// Payslips, employee documents and CVs open in the console's file viewer (with Previous and Next through the list
// they were opened from), and payslips and CVs keep a Download button. The server is faked at the Cloud Functions
// boundary: every opening it is asked for is in `calls`.
type Sent = { action: string } & Record<string, unknown>;
const world = vi.hoisted(() => ({ calls: [] as unknown[], respond: (() => ({})) as (data: never) => unknown, submission: null as unknown }));
const calls = world.calls as Sent[];
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} }, user: { uid: 'me' } }) }));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1' }, branchName: () => 'Central' }) }));
const doc = (id: string): EmployeeDocument => ({
  id,
  orgId: 'o1',
  employeeId: 'e1',
  employeeName: 'Asha Rao',
  employeeCode: 'EMP-1',
  employeeUid: 'u1',
  branchId: 'b1',
  typeId: id,
  typeName: `Paper ${id}`,
  fileName: `${id}.jpg`,
  contentType: 'image/jpeg',
  size: 10,
  number: '',
  issuedOn: null,
  expiresOn: null,
  status: 'VERIFIED',
  uploadedBy: 'u1',
  uploadedByEmail: 'asha@example.test',
  selfUploaded: true,
  verifiedByEmail: null,
  rejectReason: null,
  uploadedAt: null,
});
vi.mock('../data/hrDocuments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hrDocuments')>()),
  listDocumentTypes: async () => [],
  employeeDocuments: async () => [doc('a'), doc('b'), doc('c')],
}));
vi.mock('../data/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/site')>()),
  getSubmission: async () => world.submission,
}));

const { FileViewerHost } = await import('../shared/FileViewer');
const { PayslipList } = await import('../admin/people/payrollKit');
const { EmployeeDocumentsPanel } = await import('../admin/people/EmployeeDocuments');
const { SubmissionPage } = await import('../admin/website/Submissions');
const { resetBackendState } = await import('../data/api');

const slip = (month: string): Payslip => ({
  id: `e1_${month}`,
  employeeId: 'e1',
  employeeName: 'Asha Rao',
  employeeCode: 'EMP-1',
  employeeUid: 'u1',
  branchId: 'b1',
  month,
  days: { inMonth: 30, payable: 30, present: 30, leave: 0, absent: 0 },
  earnings: [],
  otherEarnings: [],
  otherDeductions: [],
  gross: 30000,
  pfEmployee: 0,
  esiEmployee: 0,
  pt: 0,
  tds: 0,
  deductions: 0,
  net: 30000,
  employerCost: 30000,
  missingSalary: false,
  problems: [],
  published: true,
});
const pdf = (name: string) => ({ fileName: name, contentType: 'application/pdf', content: btoa('%PDF-1.4') });
const opened = (action: string) => calls.filter((c) => c.action === action);

let saved: string[] = [];
beforeEach(() => {
  calls.length = 0;
  saved = [];
  resetBackendState();
  let n = 0;
  URL.createObjectURL = () => `blob:test/${++n}`;
  URL.revokeObjectURL = () => undefined;
  // A download is a click on a link with a file name: kept here instead of the browser saving it.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
});
afterEach(() => vi.restoreAllMocks());

describe('payslips', () => {
  it('View opens the payslip in the viewer, Previous and Next step through the months, and Download still saves the PDF', async () => {
    const user = userEvent.setup();
    world.respond = (d: Sent) => (d.action === 'payslips-download' ? pdf(`payslip-${String(d.month)}.pdf`) : {});
    const slips = [slip('2026-11'), slip('2026-10')];
    render(
      <>
        <PayslipList orgId="o1" slips={slips} />
        <FileViewerHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: ft.viewPayslipFor('Asha Rao', monthName('2026-10')) }));
    const dialog = await screen.findByRole('dialog', { name: ft.payslipName('Asha Rao', monthName('2026-10')) });
    expect(await within(dialog).findByTitle(ft.pdfFrame(ft.payslipName('Asha Rao', monthName('2026-10'))))).toBeInTheDocument();
    expect(dialog).toHaveTextContent(ft.position(2, 2));
    expect(within(dialog).getByRole('link', { name: ft.download })).toHaveAttribute('download', 'payslip-2026-10.pdf');
    expect(opened('payslips-download')).toEqual([expect.objectContaining({ orgId: 'o1', employeeId: 'e1', month: '2026-10' })]);

    // The other month, fetched when it is shown; back again costs nothing.
    await user.click(within(dialog).getByRole('button', { name: ft.previousFile }));
    expect(await screen.findByRole('dialog', { name: ft.payslipName('Asha Rao', monthName('2026-11')) })).toBeInTheDocument();
    expect(await screen.findByTitle(ft.pdfFrame(ft.payslipName('Asha Rao', monthName('2026-11'))))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: ft.nextFile }));
    await screen.findByRole('dialog', { name: ft.payslipName('Asha Rao', monthName('2026-10')) });
    expect(opened('payslips-download').map((c) => c.month)).toEqual(['2026-10', '2026-11']);
    await user.click(screen.getByRole('button', { name: /close/i }));

    // Download, as before: saved under the server's name.
    await user.click(screen.getByRole('button', { name: ft.downloadPayslipFor('Asha Rao', monthName('2026-11')) }));
    await waitFor(() => expect(saved).toEqual(['payslip-2026-11.pdf']));
  });
});

describe('employee documents', () => {
  it('Open shows the document in the viewer, at its place in the list', async () => {
    const user = userEvent.setup();
    world.respond = (d: Sent) => (d.action === 'documents-open' ? { fileName: `${String(d.documentId)}.jpg`, contentType: 'image/jpeg', content: btoa('scan') } : {});
    const employee = { id: 'e1', orgId: 'o1', code: 'EMP-1', uid: 'u1', fullName: 'Asha Rao', branchId: 'b1', status: 'ACTIVE' } as Employee;
    render(
      <>
        <EmployeeDocumentsPanel orgId="o1" employee={employee} canManage canVerify={false} onChanged={() => undefined} />
        <FileViewerHost />
      </>,
    );
    await user.click(await screen.findByRole('button', { name: `${ht.open} Paper b` }));
    const name = ft.documentName('Paper b', 'Asha Rao');
    expect(await screen.findByRole('img', { name })).toHaveAttribute('src', 'blob:test/1');
    expect(screen.getByRole('dialog', { name })).toHaveTextContent(ft.position(2, 3));
    await user.click(screen.getByRole('button', { name: ft.nextFile }));
    expect(await screen.findByRole('img', { name: ft.documentName('Paper c', 'Asha Rao') })).toBeInTheDocument();
    // One opening on the record per document shown.
    expect(opened('documents-open').map((c) => c.documentId)).toEqual(['b', 'c']);
  });
});

describe('CVs', () => {
  it('View CV opens it in the viewer (a Word file offers its download there), and Download CV saves it', async () => {
    const user = userEvent.setup();
    world.submission = {
      id: 's1',
      form: 'JOB',
      name: 'Ravi Kumar',
      phone: '9876543210',
      email: '',
      message: '',
      city: '',
      readers: '',
      experience: '',
      branchId: 'b1',
      branchName: 'Central',
      jobId: 'j1',
      jobTitle: 'Librarian',
      page: '/careers',
      resume: { name: 'ravi-cv.docx' },
      handled: false,
      createdAt: '2026-11-12T10:00:00.000Z',
    } satisfies Submission;
    world.respond = (d: Sent) => (d.action === 'site-resume' ? { name: 'ravi-cv.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: btoa('PK') } : {});
    render(
      <MemoryRouter initialEntries={[paths.adminWebsiteSubmission('s1')]}>
        <Routes>
          <Route path={paths.adminWebsiteSubmission(':submissionId')} element={<SubmissionPage />} />
        </Routes>
        <FileViewerHost />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: ft.viewCv('ravi-cv.docx') }));
    const dialog = await screen.findByRole('dialog', { name: ft.cvName('Ravi Kumar') });
    expect(await within(dialog).findByText(ft.noPreview)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: ft.downloadNamed('ravi-cv.docx') })).toHaveAttribute('download', 'ravi-cv.docx');
    expect(within(dialog).queryByRole('link', { name: ft.openTab })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /close/i }));

    await user.click(screen.getByRole('button', { name: st.downloadCv('ravi-cv.docx') }));
    await waitFor(() => expect(saved).toEqual(['ravi-cv.docx']));
    expect(opened('site-resume')).toHaveLength(2);
  });
});
