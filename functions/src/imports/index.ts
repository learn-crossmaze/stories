// Importing from an old system (docs/IMPORT.md): members with their family members, the plans running today, deposits
// held and books on loan, from Excel or CSV files the browser reads. Each file is checked row by row (changing
// nothing), imported in parts by a job, and can be rolled back while nothing has happened to what it brought in.
// Nothing imports this module but the composition root (routes.ts, index.ts) and the maintenance job.
import { inModule } from '../core/modules.js';
import * as batches from './batches.js';

/** The console's actions. The module came after the switches, so it is Off on the live project until switched on (D37). */
export const routes = inModule('imports', {
  'imports-create': batches.create,
  'imports-addRows': batches.addRows,
  'imports-check': batches.check,
  'imports-run': batches.run,
  'imports-rollback': batches.rollback,
  'imports-cancel': batches.cancel,
  'imports-stop': batches.stop,
  'imports-list': batches.list,
  'imports-get': batches.get,
  'imports-rows': batches.rows,
});

/** The job's slices (index.ts `imports.work`) and the maintenance job's pick-up of a batch whose slice stopped. */
export { resumeStalledImports, runImportTask, workImport } from './job.js';
