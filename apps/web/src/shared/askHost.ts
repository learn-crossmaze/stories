import { reportError } from './reportError';

// Questions asked in the app's own dialog (Ask.tsx draws it), never the browser's confirm box (as LITMUS's
// askHost.ts): the same look as every other dialog, on a phone too. Kept apart from the dialog so that data code and
// pages can ask without importing React components. <AskHost /> is mounted once by each shell.

export interface ConfirmOptions {
  /** The question itself, short: the dialog's title ("Delete this submission?"). */
  title: string;
  /** What happens if the answer is yes, under the title. */
  message?: string;
  /** The yes button (default "Yes"). Say what it does: "Delete", "Close and clear". */
  confirmLabel?: string;
  /** The no button (default "Cancel"). */
  cancelLabel?: string;
  /** Yes loses something: the yes button is red, and focus starts on the no button. */
  danger?: boolean;
}

export interface AskRequest {
  options: ConfirmOptions;
  answer: (yes: boolean) => void;
}

type Host = (request: AskRequest) => void;
let host: Host | null = null;

/** The mounted AskHost registers here (null when it goes). */
export function setAskHost(next: Host | null): void {
  host = next;
}

/**
 * Asks a yes/no question in the app's own dialog. Resolves to true for yes, false for no, Escape, the close button
 * or a click outside. Without a host (nothing mounted to ask with) the answer is no, the safe one, and it is reported.
 */
export function confirmAsk(options: ConfirmOptions): Promise<boolean> {
  const ask = host;
  if (!ask) {
    reportError(new Error('A question was asked with no AskHost mounted'), 'ask', { title: options.title });
    return Promise.resolve(false);
  }
  return new Promise((resolve) => ask({ options, answer: resolve }));
}
