import type { Flow, FlowNode } from '../../help/kit';
import { Icon } from '../../shared/ui';
import { hp } from '../../strings/help';

// A guide's flow chart as plain HTML (docs/HELP.md): boxes top to bottom joined by arrows, a question's other way
// beside it. An ordered list, so a screen reader reads it as steps in order, each box saying what kind it is.

const kindWord = (n: FlowNode) => (n.kind === 'start' ? hp.flowStart : n.kind === 'end' ? hp.flowEnd : n.kind === 'decision' ? hp.flowQuestion : null);

export function FlowChart({ flow }: { flow: Flow }) {
  const textOf = (id: string) => flow.nodes.find((n) => n.id === id)?.text ?? id;
  return (
    <figure className="flow-chart">
      <figcaption className="h4">{flow.title}</figcaption>
      <ol className="flow-nodes" aria-label={hp.flowLabel(flow.title)}>
        {flow.nodes.map((n, i) => {
          const kind = kindWord(n);
          const last = i === flow.nodes.length - 1;
          return (
            <li key={n.id} className={`flow-node flow-${n.kind}`}>
              <div className="flow-box">
                {kind && <span className="sr-only">{kind}: </span>}
                <span className="flow-text">{n.text}</span>
                {n.who && <span className="flow-who">{hp.flowWho(n.who)}</span>}
              </div>
              {n.kind === 'decision' && n.no && (
                <p className="flow-branch">
                  <strong>{n.no.label ?? hp.flowNo}:</strong> {n.no.text}
                  {n.no.to ? <span className="muted"> ({hp.flowGoTo(textOf(n.no.to))})</span> : null}
                </p>
              )}
              {!last && (
                <div className="flow-arrow" aria-hidden="true">
                  {n.kind === 'decision' && <span className="flow-arrow-label">{n.yes ?? hp.flowYes}</span>}
                  <Icon name="arrowDown" />
                </div>
              )}
              {!last && n.kind === 'decision' && <span className="sr-only">{n.yes ?? hp.flowYes}:</span>}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
