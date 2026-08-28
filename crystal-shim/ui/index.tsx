import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type ComponentType,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import * as LucideIcons from 'lucide-react';

/**
 * Stand-in for `@crystal/ui`. See ../README.md.
 *
 * Every colour is a var(--token) so that swapping in the real package changes
 * the look to match the platform without touching a call site. Reuse these
 * before hand-rolling an equivalent — the kit's integration checklist checks
 * for exactly that.
 *
 * The surface here is deliberately limited to what DESIGN-SYSTEM.md §6 and its
 * "Reuse before you rebuild" list say the real package exports: Button, Input,
 * Badge, Table, Modal, Spinner, CrystalLogo, AppIcon, ApplicationCard. Anything
 * this application needs that is NOT on that list — cards, page scaffolding,
 * empty states, form fields — lives in `client/src/components/ui/` instead,
 * built from the same tokens. DESIGN-SYSTEM.md explicitly sanctions that route
 * ("If you need a component the platform does not have, build it with the
 * tokens above"), and it keeps integration a deletion: a component invented
 * here would have to be reconciled against the real package at every call site.
 *
 * `Table` is likewise absent on purpose. The kit describes its appearance but
 * not its props, and guessing an API is the divergence this file exists to
 * avoid — the `.cr-table` classes below are used with plain semantic markup.
 */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...rest
}: ButtonProps) {
  const classes = [
    'cr-btn',
    `cr-btn--${variant}`,
    size !== 'md' ? `cr-btn--${size}` : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    // Loading disables interaction as well as showing the spinner: the kit calls
    // out double-submits as a real problem, and a spinner that still accepts
    // clicks does nothing to stop one.
    <button className={classes} disabled={disabled ?? loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <Spinner size={14} label="Working" /> : null}
      {children}
    </button>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

/**
 * Status badge. Always renders a text label alongside the colour — the design
 * system requires that colour is never the only signal.
 */
export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: BadgeTone;
  children: ReactNode;
}) {
  return <span className={`cr-badge cr-badge--${tone}`}>{children}</span>;
}

/**
 * 40px, 1px border, `--radius-md`. An error shows a red border AND a message
 * below it — the design system forbids colour as the only signal, so `invalid`
 * only styles the control; the message is the caller's to render.
 */
export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export function Input({ invalid = false, className = '', ...rest }: InputProps) {
  return (
    <input
      className={['cr-input', invalid ? 'cr-input--invalid' : '', className].filter(Boolean).join(' ')}
      aria-invalid={invalid || undefined}
      {...rest}
    />
  );
}

/** Indeterminate progress. `label` is announced; the glyph itself is decorative. */
export function Spinner({ label = 'Loading', size = 16 }: { label?: string; size?: number }) {
  return (
    <span className="cr-spinner" role="status" aria-live="polite" style={{ width: size, height: size }}>
      <span className="cr-spinner__sr">{label}</span>
    </span>
  );
}

/**
 * A Lucide glyph by the name a manifest declares (`"icon": "ClipboardCheck"`).
 *
 * Unknown names fall back to a generic grid rather than throwing — the kit says
 * so explicitly, and a typo in a manifest should not blank a dashboard.
 */
export function AppIcon({ name, size = 24 }: { name: string; size?: number }) {
  const icons = LucideIcons as unknown as Record<string, ComponentType<{ size?: number; strokeWidth?: number }>>;
  const Glyph = icons[name] ?? icons.LayoutGrid;
  return Glyph ? <Glyph size={size} strokeWidth={1.75} /> : null;
}

export function CrystalLogo({ height = 24 }: { height?: number }) {
  // Copied into public/ per the kit's instruction to keep the filenames exactly
  // as shipped; falls back to a text mark so a missing asset is not a blank gap.
  //
  // Resolved against the configured base, not the server root. This application
  // is mounted at `/assessment-engine/`, so a root-absolute path 404s — and
  // because the fallback below hides the image, it did so silently: the mark
  // was simply absent from every screen.
  return (
    <img
      src={`${import.meta.env.BASE_URL}crystalts_logo.png`}
      alt="Crystal Technology Services"
      height={height}
      onError={(e) => {
        (e.currentTarget as HTMLImageElement).style.display = 'none';
      }}
    />
  );
}

/**
 * Max width 560px, backdrop blur, Escape and backdrop click close it. Focus is
 * trapped and restored to the trigger — DESIGN-SYSTEM.md §9 requires both, and
 * a modal that leaks focus to the page behind it is unusable by keyboard.
 */
export function Modal({
  open,
  title,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreTo.current = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;

      const focusable = panelRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restoreTo.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="cr-modal__backdrop" onMouseDown={onClose}>
      <div
        ref={panelRef}
        className="cr-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="cr-modal__title">{title}</h2>
        <div className="cr-modal__body">{children}</div>
        {footer ? <div className="cr-modal__footer">{footer}</div> : null}
      </div>
    </div>
  );
}

/**
 * Platform header: brand, a link back to the dashboard, and the user menu. Its
 * job is to make a full page load between applications still feel like one
 * product, so the markup deliberately mirrors the shell's.
 */
export function CrystalHeader({
  appName,
  userName,
  dashboardUrl = '/',
  right,
}: {
  appName: string;
  userName?: string;
  dashboardUrl?: string;
  right?: ReactNode;
}) {
  return (
    <header className="cr-header">
      <a className="cr-header__brand" href={dashboardUrl}>
        <CrystalLogo height={24} />
        <span>Crystal One</span>
      </a>
      <span className="cr-header__app">{appName}</span>
      <div className="cr-header__spacer" />
      {right}
      {userName ? <span className="cr-header__user">{userName}</span> : null}
    </header>
  );
}
