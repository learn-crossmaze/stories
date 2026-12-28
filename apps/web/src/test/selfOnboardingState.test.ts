import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the shell's one shared read asks for: the person's own record, and what is missing only while there is
// something for them to fill in.
const read = vi.hoisted(() => ({
  myEmployee: vi.fn(),
  forgetMyEmployee: vi.fn(),
  getPrivateProfile: vi.fn(),
  employeeDocuments: vi.fn(),
  listDocumentTypes: vi.fn(),
  myOffers: vi.fn(),
  config: vi.fn(),
}));

vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  doc: (_db: unknown, path: string) => ({ path }),
  getDoc: async (ref: { path: string }) => ({ data: () => read.config(ref.path) }),
}));
vi.mock('../data/hr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hr')>()),
  myEmployee: read.myEmployee,
  forgetMyEmployee: read.forgetMyEmployee,
  getPrivateProfile: read.getPrivateProfile,
}));
vi.mock('../data/hrDocuments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/hrDocuments')>()),
  employeeDocuments: read.employeeDocuments,
  listDocumentTypes: read.listDocumentTypes,
}));

vi.mock('../data/offers', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/offers')>()), myOffers: read.myOffers }));

const { myOnboarding, myOnboardingState, ONBOARDING_CHANGED, onboardingChanged, PROFILE_FIELDS, withIdDetails } = await import('../data/selfOnboarding');

beforeEach(() => {
  for (const f of Object.values(read)) f.mockReset();
  read.myEmployee.mockResolvedValue({ id: 'e1', uid: 'u1', status: 'ACTIVE', photoUrl: null });
  read.getPrivateProfile.mockResolvedValue({ pan: 'ABCDE1234F' });
  // 2026-12-24: the ID details follow Master Control → Staff details (config/control), HR's list the rest.
  read.config.mockImplementation((path: string) =>
    path.endsWith('/config/control')
      ? { staff: { idDetails: { aadhaar: 'OPTIONAL', pan: 'REQUIRED', bank: 'OPTIONAL', uan: 'OPTIONAL', esiNumber: 'OPTIONAL' } } }
      : { selfOnboardingFields: ['pan', 'photo'] },
  );
  read.listDocumentTypes.mockResolvedValue([
    { id: 'pan-card', name: 'PAN card', status: 'ACTIVE', required: true, selfUpload: true },
    { id: 'medical', name: 'Medical certificate', status: 'ACTIVE', required: false, selfUpload: true },
  ]);
  read.employeeDocuments.mockResolvedValue([{ typeId: 'pan-card', status: 'REJECTED', rejectReason: 'Blurred' }]);
  read.myOffers.mockResolvedValue([]);
});

describe('the person’s own record and self-onboarding status', () => {
  it('gives the record together with what is still missing', async () => {
    const s = await myOnboardingState('o1', 'u1');
    expect(s.employee?.id).toBe('e1');
    expect(s.status).toMatchObject({ total: 3, done: 1 });
    expect(s.status?.missing.map((i) => i.key)).toEqual(['photo', 'doc:pan-card']);
    expect(s.status?.missing[1].note).toContain('Blurred');
    // The person's own documents are asked for by account, as the rules require.
    expect(read.employeeDocuments).toHaveBeenCalledWith('o1', 'e1', 'u1');
    expect(await myOnboarding('o1', 'u1')).toMatchObject({ total: 3 });
  });

  it('while joining, answering the released offer letter is an item, done once accepted (docs/DECISIONS.md D41)', async () => {
    read.myEmployee.mockResolvedValue({ id: 'e1', uid: 'u1', status: 'ONBOARDING', photoUrl: null });
    const offer = { id: 'l1', kind: 'OFFER', status: 'RELEASED', acceptBy: '2099-01-31', acceptance: { status: 'WAITING' } };
    read.myOffers.mockResolvedValue([offer]);
    let s = await myOnboardingState('o1', 'u1');
    expect(s.status?.missing.map((i) => i.key)).toEqual(['offer', 'photo', 'doc:pan-card']);
    expect(s.status?.missing[0]).toMatchObject({ kind: 'offer', label: 'Accept your offer letter', note: expect.stringContaining('2099') });
    read.myOffers.mockResolvedValue([{ ...offer, acceptance: { status: 'ACCEPTED' } }]);
    s = await myOnboardingState('o1', 'u1');
    expect(s.status).toMatchObject({ total: 4, done: 2 });
    expect(s.status?.items[0]).toMatchObject({ key: 'offer', done: true });
    // A declined offer, or one whose date has passed, is HR's to settle: no item nags about it.
    for (const other of [
      { ...offer, acceptance: { status: 'DECLINED' } },
      { ...offer, acceptBy: '2020-01-01' },
      { ...offer, status: 'WITHDRAWN' },
    ]) {
      read.myOffers.mockResolvedValue([other]);
      expect((await myOnboardingState('o1', 'u1')).status?.items.map((i) => i.key)).not.toContain('offer');
    }
  });

  it('needs the ID and bank details Staff details marks as needed, whatever HR’s list says (review 2026-12-24)', () => {
    const idDetails = { aadhaar: 'REQUIRED', pan: 'OFF', bank: 'OPTIONAL', uan: 'REQUIRED', esiNumber: 'OPTIONAL' } as const;
    // PAN on HR's list but not collected, the bank account there but optional: neither is needed; Aadhaar and UAN are.
    expect(withIdDetails(['dob', 'pan', 'bank', 'photo'], idDetails)).toEqual(['dob', 'aadhaar', 'uan', 'photo']);
    // Every personal detail still follows HR's list alone.
    expect(withIdDetails([], { aadhaar: 'OFF', pan: 'OFF', bank: 'OFF', uan: 'OFF', esiNumber: 'OFF' })).toEqual([]);
    expect(withIdDetails(PROFILE_FIELDS, { aadhaar: 'OFF', pan: 'OFF', bank: 'OFF', uan: 'OFF', esiNumber: 'OFF' })).toEqual([
      'dob',
      'gender',
      'bloodGroup',
      'personalEmail',
      'personalPhone',
      'currentAddress',
      'permanentAddress',
      'emergency',
      'photo',
    ]);
  });

  it('asks nothing about offers once someone has joined', async () => {
    await myOnboardingState('o1', 'u1');
    expect(read.myOffers).not.toHaveBeenCalled();
  });

  it('keeps the record of someone who is leaving and reads nothing more (My profile still shows it)', async () => {
    read.myEmployee.mockResolvedValue({ id: 'e1', uid: 'u1', status: 'OFFBOARDING' });
    expect(await myOnboardingState('o1', 'u1')).toEqual({ employee: { id: 'e1', uid: 'u1', status: 'OFFBOARDING' }, status: null });
    for (const f of [read.getPrivateProfile, read.config, read.listDocumentTypes, read.employeeDocuments, read.myOffers]) expect(f).not.toHaveBeenCalled();
  });

  it('has nothing for someone with no employee record here', async () => {
    read.myEmployee.mockResolvedValue(null);
    expect(await myOnboardingState('o1', 'u1')).toEqual({ employee: null, status: null });
    expect(await myOnboarding('o1', 'u1')).toBeNull();
  });

  it('a save forgets the record kept from before, then tells everyone showing it to read again', () => {
    const order: string[] = [];
    read.forgetMyEmployee.mockImplementation(() => order.push('forget'));
    const heard = () => order.push('event');
    window.addEventListener(ONBOARDING_CHANGED, heard);
    onboardingChanged();
    window.removeEventListener(ONBOARDING_CHANGED, heard);
    expect(order).toEqual(['forget', 'event']);
  });
});
