import { useEffect, useRef, useState } from 'react';

import { newSearchSession, type PlaceAddress, type PlaceSuggestion, placeAddress, type SearchScope, searchAddress } from '../data/delivery';
import { dt } from '../strings/delivery';
import { TextField } from './fields';

// Address search with Google Maps (docs/DELIVERY.md §8): the browser never calls Google; each search goes through the
// server, which holds the key. Suggestions are real buttons; choosing one fills the address fields. Shown only where
// Maps is on at the branch; the fields below always work without it.

const WAIT_MS = 350;

export function AddressSearch({ scope, onChosen }: { scope: SearchScope; onChosen: (a: PlaceAddress) => void }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<PlaceSuggestion[] | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed' | 'chosen'>('idle');
  const session = useRef(newSearchSession());
  const asked = useRef(0);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 3) {
      setFound(null);
      return;
    }
    const n = ++asked.current;
    const timer = setTimeout(() => {
      setState('busy');
      searchAddress(scope, q, session.current)
        .then((r) => {
          if (n !== asked.current) return;
          setFound(r.suggestions);
          setState('idle');
        })
        .catch(() => {
          if (n === asked.current) setState('failed');
        });
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [text, scope]);

  const choose = async (s: PlaceSuggestion) => {
    setState('busy');
    try {
      const { address } = await placeAddress(scope, s.placeId, session.current);
      onChosen(address);
      setFound(null);
      setText('');
      setState('chosen');
      // The next search is a new billed session.
      session.current = newSearchSession();
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="address-search span-2">
      <TextField
        label={dt.search.label}
        hint={dt.search.hint}
        value={text}
        onChange={(v) => {
          setText(v);
          if (state === 'chosen') setState('idle');
        }}
        autoComplete="off"
      />
      <div aria-live="polite">
        {state === 'busy' && <p className="muted small">{dt.search.searching}</p>}
        {state === 'failed' && <p className="muted small">{dt.search.failed}</p>}
        {state === 'chosen' && <p className="muted small">{dt.search.chosen}</p>}
        {found && found.length === 0 && state === 'idle' && <p className="muted small">{dt.search.none}</p>}
      </div>
      {found && found.length > 0 && (
        <ul className="suggestions">
          {found.map((s) => (
            <li key={s.placeId}>
              <button type="button" className="btn btn-text" onClick={() => void choose(s)}>
                {dt.search.choose(s.main, s.secondary)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
