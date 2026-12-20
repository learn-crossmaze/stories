// Follow-up actions on an incident (docs/INCIDENTS.md): something to do about it, given to someone at the branch with a
// day it is due, marked done by them or by those handling the incident. An incident closes only once every one is done.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { id, reason } from '../core/schemas.js';
import { staffAtBranch, staffOf } from '../core/staff.js';
import { tellAbout } from './incidents.js';
import { day, type FollowUp, incidentsCol, involvedOf, loadIncident, MAX_ACTIONS, requireOpen, requireSee, rightsOver } from './model.js';

const doer = (actor: { uid: string; email: string | null }, requestId: string) => ({ actorUid: actor.uid, actorEmail: actor.email, requestId });

/** Adds a follow-up action, given to someone at the branch (they are told), by those handling the incident. */
export const addAction = command(
  'incidents-addAction',
  z.strictObject({ orgId: id, incidentId: id, text: z.string().trim().min(3, 'Say what is to be done.').max(300), ownerUid: id, dueOn: day }),
  async ({ actor, input, requestId }, tx) => {
    const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
    const r = await rightsOver(actor, input.orgId, incident, tx);
    requireSee(r);
    if (!r.manage && !r.handler) throw errors.forbidden('Only those who handle the branch’s incidents, or its handler, can add actions.');
    requireOpen(incident);
    if (incident.actions.length >= MAX_ACTIONS) throw errors.conflict('INCIDENT_TOO_MANY', `An incident keeps ${MAX_ACTIONS} follow-up actions at most.`);
    const owner = await staffAtBranch(tx, input.orgId, incident.branchId, input.ownerUid, 'ownerUid');
    const action: FollowUp = { id: incidentsCol(input.orgId).doc().id, text: input.text, owner, dueOn: input.dueOn, done: false, doneAt: null, doneBy: null };
    const actions = [...incident.actions, action];
    tx.update(ref, { actions, involved: involvedOf({ ...incident, actions }), updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, doer(actor, requestId), input.orgId, {
      action: incident.restricted ? 'incident.restricted.addAction' : 'incident.addAction',
      entityType: 'incident',
      entityId: input.incidentId,
      branchId: incident.branchId,
      // The action's id, owner and day, never what it says (it may name the people involved: D83).
      before: null,
      after: { actionId: action.id, ownerUid: owner.uid, dueOn: action.dueOn },
    });
    const tell =
      owner.uid === actor.uid
        ? null
        : {
            orgId: input.orgId,
            incidentId: input.incidentId,
            branchId: incident.branchId,
            number: incident.number,
            restricted: incident.restricted,
            to: [owner.uid],
            kind: 'incident.action' as const,
            title: 'An action on an incident was given to you',
          };
    return { incidentId: input.incidentId, actionId: action.id, tell };
  },
  (r, ctx) => tellAbout(r.tell, ctx),
);

/** Marks a follow-up action done (or not done after all): by its owner, or those handling the incident. */
export const setActionDone = command('incidents-setActionDone', z.strictObject({ orgId: id, incidentId: id, actionId: id, done: z.boolean() }), async ({ actor, input, requestId }, tx) => {
  const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident, tx);
  requireSee(r);
  const action = incident.actions.find((a) => a.id === input.actionId);
  if (!action) throw errors.notFound('Action');
  if (!r.manage && !r.handler && action.owner.uid !== actor.uid) throw errors.forbidden('Only the action’s owner, or those handling the incident, can mark it.');
  requireOpen(incident);
  if (action.done === input.done) return { incidentId: input.incidentId, done: input.done };
  // An array element can't hold a server timestamp: the time of the transaction is close enough.
  const actions = incident.actions.map((a) => (a.id === action.id ? { ...a, done: input.done, doneAt: input.done ? Timestamp.now() : null, doneBy: input.done ? staffOf(actor) : null } : a));
  tx.update(ref, { actions, updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: incident.restricted ? 'incident.restricted.actionDone' : 'incident.actionDone',
    entityType: 'incident',
    entityId: input.incidentId,
    branchId: incident.branchId,
    before: { actionId: action.id, done: action.done },
    after: { actionId: action.id, done: input.done },
  });
  return { incidentId: input.incidentId, done: input.done };
});

/** Takes a follow-up action off an incident, with a reason (it was a mistake, or no longer needed). */
export const removeAction = command('incidents-removeAction', z.strictObject({ orgId: id, incidentId: id, actionId: id, reason }), async ({ actor, input, requestId }, tx) => {
  const { ref, incident } = await loadIncident(tx, input.orgId, input.incidentId);
  const r = await rightsOver(actor, input.orgId, incident, tx);
  requireSee(r);
  if (!r.manage && !r.handler) throw errors.forbidden('Only those who handle the branch’s incidents, or its handler, can remove actions.');
  requireOpen(incident);
  const action = incident.actions.find((a) => a.id === input.actionId);
  if (!action) throw errors.notFound('Action');
  const actions = incident.actions.filter((a) => a.id !== action.id);
  tx.update(ref, { actions, involved: involvedOf({ ...incident, actions }), updatedAt: FieldValue.serverTimestamp() });
  recordAudit(tx, doer(actor, requestId), input.orgId, {
    action: incident.restricted ? 'incident.restricted.removeAction' : 'incident.removeAction',
    entityType: 'incident',
    entityId: input.incidentId,
    branchId: incident.branchId,
    reason: input.reason,
    before: { actionId: action.id, ownerUid: action.owner.uid, dueOn: action.dueOn, done: action.done },
    after: null,
  });
  return { incidentId: input.incidentId };
});
