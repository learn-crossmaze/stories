// The index audit for the security rules tests (docs/TESTING.md, Index audit). They read with the web SDK, as the
// console and the member area do, and the emulator serves any query without an index, so each query they run is
// recorded by its shape (functions/test/indexAudit/clientShape.ts), to be checked against
// firebase/firestore.indexes.json when the run ends (./indexAudit.global.mjs). The reads themselves are unchanged.
import { vi } from 'vitest';

import { aggregatedFields, clientQueryShape } from '../../functions/test/indexAudit/clientShape.ts';
import { keepShape, RECORDS } from '../../functions/test/indexAudit/shapes.ts';

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal();
  const kept =
    (read) =>
    (q, ...rest) => {
      keepShape(RECORDS.rules, clientQueryShape(q));
      return read(q, ...rest);
    };
  return {
    ...actual,
    getDocs: kept(actual.getDocs),
    getDocsFromServer: kept(actual.getDocsFromServer),
    getCountFromServer: kept(actual.getCountFromServer),
    getAggregateFromServer: (q, spec, ...rest) => {
      keepShape(RECORDS.rules, clientQueryShape(q, aggregatedFields(spec)));
      return actual.getAggregateFromServer(q, spec, ...rest);
    },
    onSnapshot: (ref, ...rest) => (ref?.type === 'document' ? actual.onSnapshot(ref, ...rest) : kept(actual.onSnapshot)(ref, ...rest)),
  };
});
