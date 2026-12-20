// When the security rules tests end, checks every query shape they ran against firebase/firestore.indexes.json and
// fails the run when an index is missing (./indexAudit.setup.mjs records them; docs/TESTING.md, Index audit).
import { auditRun } from '../../functions/test/indexAudit/globalSetup.ts';
import { RECORDS } from '../../functions/test/indexAudit/shapes.ts';

export default auditRun(RECORDS.rules, 'the security rules tests');
