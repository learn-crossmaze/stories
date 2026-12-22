// Master Control → Maps (Super Admins; docs/DELIVERY.md §8): the Google Maps API key that address search, fees by
// distance and route order use. The key is write-only: the page learns only that one is saved (D23). Server:
// functions/src/platform/maps.ts.
import { call, command } from './api';

export interface MapsSettings {
  enabled: boolean;
  /** A key is saved (the page never sees it). */
  hasApiKey: boolean;
  /** The saved key can no longer be opened: it has to be entered again. */
  keyUnreadable: boolean;
  updatedAt: string | null;
}

export const loadMapsSettings = () => call<MapsSettings>('platform-mapsSettings', {});
export const saveMapsSettings = (s: { enabled: boolean; apiKey: string }) => command<{ enabled: boolean; hasApiKey: boolean }>('platform-saveMapsSettings', s);
export const testMaps = (text: string) => call<{ found: boolean; formatted: string | null }>('platform-testMaps', text ? { text } : {});
