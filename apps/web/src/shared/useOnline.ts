import { useEffect, useState } from 'react';

/**
 * Whether the browser says it is connected (navigator.onLine), kept up to date by its online and offline events.
 * "Online" can still mean a network that reaches nothing; "offline" is certain.
 */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    // It may have changed between the first render and now.
    update();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}
