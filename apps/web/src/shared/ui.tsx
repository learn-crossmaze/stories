import { type ReactNode, useEffect, useRef, useState } from 'react';

import { t } from '../strings';
import { watchPhoneCards } from './phoneCards';
import { useInModulePage } from './pageTitle';

import {
  ArrowDown,
  Banknote,
  Bell,
  BookOpen,
  Bookmark,
  Building2,
  CalendarDays,
  Camera,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  CircleQuestionMark,
  Clock,
  Compass,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Folder,
  Gauge,
  GraduationCap,
  History,
  House,
  IdCard,
  KeyRound,
  Laptop,
  LayoutDashboard,
  LibraryBig,
  LogOut,
  type LucideIcon,
  Mail,
  Megaphone,
  Menu,
  MessageSquare,
  Network,
  Package,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  RotateCw,
  ScanBarcode,
  Search,
  SlidersHorizontal,
  SquareTerminal,
  Store,
  Tag,
  TriangleAlert,
  Truck,
  Upload,
  User,
  Users,
  Wallet,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

// Small shared UI pieces. Icons are lucide outline icons (ISC licence), as in LITMUS; named imports keep the bundle
// to the icons used.

const icons = {
  home: House,
  parcel: Package,
  explore: Compass,
  book: BookOpen,
  truck: Truck,
  person: User,
  dashboard: LayoutDashboard,
  building: Building2,
  store: Store,
  people: Users,
  history: History,
  folder: Folder,
  camera: Camera,
  scan: ScanBarcode,
  shelves: LibraryBig,
  bookmark: Bookmark,
  wallet: Wallet,
  print: Printer,
  upload: Upload,
  plus: Plus,
  palette: Palette,
  check: Check,
  alert: TriangleAlert,
  menu: Menu,
  close: X,
  logout: LogOut,
  key: KeyRound,
  chat: MessageSquare,
  tune: SlidersHorizontal,
  badge: IdCard,
  tree: Network,
  expand: ChevronDown,
  chevronRight: ChevronRight,
  console: SquareTerminal,
  bell: Bell,
  insights: ChartColumn,
  payments: Banknote,
  calendar: CalendarDays,
  clock: Clock,
  card: CreditCard,
  refresh: RefreshCw,
  search: Search,
  menuHide: PanelLeftClose,
  menuShow: PanelLeftOpen,
  phone: Phone,
  download: Download,
  versions: Tag,
  chevronLeft: ChevronLeft,
  zoomIn: ZoomIn,
  zoomOut: ZoomOut,
  rotate: RotateCw,
  external: ExternalLink,
  sheet: FileSpreadsheet,
  mail: Mail,
  speed: Gauge,
  help: CircleQuestionMark,
  training: GraduationCap,
  arrowDown: ArrowDown,
  wrench: Wrench,
  checklist: ClipboardCheck,
  megaphone: Megaphone,
  laptop: Laptop,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof icons;

export function Icon({ name }: { name: IconName }) {
  const Svg = icons[name];
  return <Svg className="icon" width={24} height={24} strokeWidth={2} aria-hidden="true" focusable="false" />;
}

/** Nothing to show. `page` when it stands in for a whole page: its title becomes the page heading. */
export function EmptyState({ icon, title, message, page = false }: { icon: IconName; title: string; message: string; page?: boolean }) {
  // On a module's page the module's name is the <h1> (shared/pageTitle.tsx).
  const inModulePage = useInModulePage();
  const Heading = page && !inModulePage ? 'h1' : 'h2';
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} />
      </span>
      <Heading>{title}</Heading>
      <p>{message}</p>
    </div>
  );
}

/** A staff page opened before an organization is chosen. */
export const NoOrgState = () => <EmptyState page icon="building" title={t.noOrgTitle} message={t.noOrgMessage} />;

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty-state" role="alert">
      <span className="empty-icon empty-icon-danger">
        <Icon name="alert" />
      </span>
      <p>{message}</p>
      {onRetry && (
        <button type="button" className="btn btn-outlined" onClick={onRetry}>
          {t.retry}
        </button>
      )}
    </div>
  );
}

/**
 * A table in its card. In the staff console on a phone (below 640px) each row becomes a card of its own, every value
 * named by its column heading (phoneCards.ts); `cards={false}` keeps a very wide grid a table instead. A table that
 * scrolls sideways can take keyboard focus while it does, so it can be scrolled with the arrow keys.
 */
export function TableWrap({ label, cards = true, children }: { label?: string; cards?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    return el && cards ? watchPhoneCards(el) : undefined;
  }, [cards]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    check();
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className={cards ? 'table-wrap phone-cards' : 'table-wrap'} {...(scrolls && { tabIndex: 0, role: 'region', 'aria-label': label ?? t.scrollingTable })}>
      {children}
    </div>
  );
}

/** Placeholder rows while a table loads. */
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-list" role="status" aria-busy="true" aria-label={t.loading}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row" />
      ))}
    </div>
  );
}

export type Tone = 'ok' | 'warn' | 'info' | 'danger' | 'muted';

/** A chip: always text (and a dot), never colour alone. */
export function Badge({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return <span className={`badge badge-${tone}${className ? ` ${className}` : ''}`}>{children}</span>;
}

/**
 * A status chip for one kind of record: its tone and words for each status.
 * Unknown statuses show as they are, in the muted tone.
 */
export function makeStatusBadge<S extends string>(tones: Partial<Record<S, Tone>>, labels: Partial<Record<S, string>> | ((status: S) => string)) {
  const labelOf = typeof labels === 'function' ? labels : (s: S) => labels[s] ?? s;
  return function StatusChip({ status, className }: { status: S; className?: string }) {
    return (
      <Badge tone={tones[status] ?? 'muted'} className={className}>
        {labelOf(status)}
      </Badge>
    );
  };
}

/** Status of organizations, branches, staff, members, titles… */
export const StatusBadge = makeStatusBadge<string>(
  { ACTIVE: 'ok', ARCHIVED: 'muted', REVOKED: 'muted', SUSPENDED: 'warn', UPGRADED: 'info' },
  { ACTIVE: t.active, ARCHIVED: t.archived, REVOKED: t.revoked, SUSPENDED: t.suspended, UPGRADED: t.upgraded },
);
