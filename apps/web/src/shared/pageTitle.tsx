import { type ComponentProps, createContext, useContext } from 'react';

/**
 * Set by a module's page (the staff console's tabs, D93) around the tab it shows: the module's name is then the page's
 * one <h1>, and the title a tab's page gives itself is a heading one level down.
 */
export const InModulePage = createContext(false);

/** Whether this is drawn as a tab of a module's page. */
export const useInModulePage = () => useContext(InModulePage);

/**
 * A page's title: its <h1>, or, shown as a tab of a module's page, an <h2> for screen readers only (the tab already
 * says it on screen, and the module's name is the <h1>).
 */
export function PageTitle({ className, ...props }: ComponentProps<'h1'>) {
  if (!useInModulePage()) return <h1 className={className} {...props} />;
  return <h2 className={className ? `${className} sr-only` : 'sr-only'} {...props} />;
}
