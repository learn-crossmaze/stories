import { type ComponentProps, createContext, useContext } from 'react';

/**
 * Set by a module's page (the staff console's tabs, D93) around the tab it shows: the module's name is then the page's
 * one <h1>, and the title a tab's page gives itself is a heading one level down.
 */
export const InModulePage = createContext(false);

/** Whether this is drawn as a tab of a module's page. */
export const useInModulePage = () => useContext(InModulePage);

/**
 * Set by Master Control (D95) around the section it shows: "Master Control" is the page's one <h1>, and a section's
 * page (a panel such as Roles or WhatsApp) names itself in a heading one level down, on screen, above its settings.
 */
export const InSettingsSection = createContext(false);

/**
 * A page's title: its <h1>, or, shown as a tab of a module's page, an <h2> for screen readers only (the tab already
 * says it on screen, and the module's name is the <h1>); shown as a section of Master Control, an <h2> on screen.
 */
export function PageTitle({ className, ...props }: ComponentProps<'h1'>) {
  const section = useContext(InSettingsSection);
  const inModule = useInModulePage();
  if (section) return <h2 className={className ? `${className} cfg-section-title` : 'cfg-section-title'} {...props} />;
  if (!inModule) return <h1 className={className} {...props} />;
  return <h2 className={className ? `${className} sr-only` : 'sr-only'} {...props} />;
}
