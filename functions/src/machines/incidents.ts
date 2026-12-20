import { StateMachine } from '../core/stateMachine.js';

export const INCIDENT_STATUSES = ['REPORTED', 'IN_HAND', 'CLOSED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/**
 * An incident at a branch (incidents/; docs/INCIDENTS.md): recorded by whoever saw it or was told, taken in hand by
 * someone who handles the branch's incidents (they give it to a person to handle), closed with an outcome once its
 * follow-up actions are done, and opened again with a reason if more turns up.
 */
export const incidentMachine = new StateMachine<IncidentStatus>({
  name: 'incident',
  title: 'incident',
  collection: 'orgs/{orgId}/incidents',
  summary:
    'Something that happened at a branch: an injury, damage, theft, complaint or safety problem. Recorded by staff, given to someone to handle, ' +
    'followed up with actions that have owners and due dates, and closed with an outcome once those are done. A closed incident can be opened again ' +
    'with a reason. Sensitive ones can be restricted to owners and HR at any status.',
  states: { REPORTED: 'recorded, waiting for someone to handle it', IN_HAND: 'being handled', CLOSED: 'closed with an outcome' },
  initial: ['REPORTED'],
  transitions: [
    { from: 'REPORTED', to: 'IN_HAND', note: 'Given to someone to handle.', permission: 'incidents.manage', action: 'incident.assign' },
    { from: 'REPORTED', to: 'CLOSED', note: 'Closed with an outcome, nothing more to follow up.', permission: 'incidents.manage', action: 'incident.close' },
    {
      from: 'IN_HAND',
      to: 'CLOSED',
      note: 'Closed with an outcome by its handler or a manager, once its actions are done.',
      permission: 'incidents.manage',
      by: ['employee'],
      action: 'incident.close',
    },
    { from: 'CLOSED', to: 'IN_HAND', note: 'Opened again with a reason.', permission: 'incidents.manage', action: 'incident.reopen' },
  ],
});
