import type { ReactNode, TextareaHTMLAttributes } from 'react';

/**
 * Application-local UI primitives.
 *
 * Everything here is something DESIGN-SYSTEM.md does NOT list as part of
 * `@crystal/ui` — cards, page scaffolding, empty states, form fields, the
 * choice controls the exam runner needs. The kit's instruction for that case is
 * explicit: "If you need a component the platform does not have, build it with
 * the tokens above — and tell the platform team, because the next application
 * will need it too."
 *
 * So: every value below is a `var(--token)`. Not one literal colour, radius or
 * spacing step. If these are ever promoted into the real package, the swap is an
 * import change and nothing else.
 *
 * Reach for `@crystal/ui` first — Button, Input, Badge, Modal, Spinner and the
 * header all come from there, and a hand-rolled near-copy is the drift the kit's
 * integration checklist looks for.
 */

// ─── Page scaffolding ───────────────────────────────────────────────────────

export function PageShell({
  title,
  subtitle,
  actions,
  children,
  width = 'default',
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children?: ReactNode;
  /** `wide` for dense tables; `narrow` for reading and forms. */
  width?: 'default' | 'wide' | 'narrow';
}) {
  return (
    <main className={`page page--${width}`}>
      <header className="page__head">
        <div className="page__headings">
          <h1 className="page__title">{title}</h1>
          {subtitle ? <p className="page__subtitle">{subtitle}</p> : null}
        </div>
        {actions ? <div className="page__actions">{actions}</div> : null}
      </header>
      {children}
    </main>
  );
}

export function Card({
  children,
  className = '',
  pad = true,
}: {
  children: ReactNode;
  className?: string;
  /** Off when the card wraps a table that supplies its own edge spacing. */
  pad?: boolean;
}) {
  return <div className={['card', pad ? '' : 'card--flush', className].filter(Boolean).join(' ')}>{children}</div>;
}

export function CardHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="card__head">
      <div>
        <h2 className="card__title">{title}</h2>
        {description ? <p className="card__desc">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}

/**
 * "Every table has a designed empty state — an icon, one line of explanation,
 * and the action that fixes it" (§6). `action` is not optional decoration: an
 * empty state that only says "nothing here" leaves the user with no next step.
 */
export function EmptyState({
  icon = '◦',
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty__icon" aria-hidden="true">
        {icon}
      </div>
      <p className="empty__title">{title}</p>
      {children ? <p className="empty__body">{children}</p> : null}
      {action ? <div className="empty__action">{action}</div> : null}
    </div>
  );
}

// ─── Forms ──────────────────────────────────────────────────────────────────

/**
 * Label, control, optional hint and error, wired together.
 *
 * `aria-describedby` and `aria-invalid` are required by §9 and are the whole
 * reason this exists as a component: done by hand at each call site, one of them
 * is always forgotten, and a screen-reader user gets a red box with no reason.
 */
export function Field({
  id,
  label,
  hint,
  error,
  required = false,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required ? (
          <span className="field__required" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      {hint ? (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {children({
        id,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
      })}
      {/* Red border alone is forbidden — the message is the signal. */}
      {error ? (
        <p className="field__error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Textarea({
  invalid = false,
  className = '',
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return (
    <textarea
      className={['textarea', invalid ? 'textarea--invalid' : '', className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
}

/**
 * A selectable card — the exam runner's answer control for MCQ and true/false.
 *
 * A real `<input>` sits underneath rather than a `div` with a click handler, so
 * arrow keys, space, form semantics and the focus ring all work as the browser
 * intends. The card is the label; §9's keyboard requirement then costs nothing.
 */
export function Choice({
  name,
  value,
  type,
  checked,
  onChange,
  disabled = false,
  marker,
  children,
}: {
  name: string;
  value: string;
  type: 'radio' | 'checkbox';
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** The option letter or index, shown in the leading token. */
  marker?: string;
  children: ReactNode;
}) {
  return (
    <label className={['choice', checked ? 'choice--on' : '', disabled ? 'choice--off' : ''].filter(Boolean).join(' ')}>
      <input
        className="choice__input"
        type={type}
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span className={`choice__marker choice__marker--${type}`} aria-hidden="true">
        {marker}
      </span>
      <span className="choice__body">{children}</span>
    </label>
  );
}

// ─── Feedback ───────────────────────────────────────────────────────────────

/**
 * An inline message. `tone` sets the colour, but the text carries the meaning —
 * §9 again: status is never colour alone.
 */
export function Notice({ tone = 'info', title, children }: { tone?: 'info' | 'success' | 'warning' | 'danger'; title?: string; children: ReactNode }) {
  return (
    <div className={`notice notice--${tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      {title ? <strong className="notice__title">{title}</strong> : null}
      <div>{children}</div>
    </div>
  );
}

/**
 * One number and what it means.
 *
 * `value` is a string rather than a number so a caller has to decide what
 * "no data yet" looks like. Rendering an absent figure as 0 is the kind of
 * quiet lie that gets repeated in a meeting.
 *
 * The colour rides on a rule down the left edge and on the figure itself,
 * matching the stat cards the Skill Matrix already ships, so a row of these
 * reads the same in both applications. It is a rule and a tint, never a
 * coloured card — a wall of filled panels turns every figure into an alarm.
 */
export function Tile({
  label,
  value,
  note,
  tone = 'accent',
}: {
  label: string;
  value: string;
  note?: string;
  /** `accent` is the resting state; the rest mean something and are read. */
  tone?: 'accent' | 'success' | 'warning' | 'danger';
}) {
  return (
    <div className={`tile tile--${tone}`}>
      <span className="tile__label">{label}</span>
      <span className="tile__value tnum">{value}</span>
      {note ? <span className="tile__note">{note}</span> : null}
    </div>
  );
}

/** Full-card loading placeholder, so a pending panel does not collapse to nothing. */
export function LoadingBlock({ label = 'Loading…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-live="polite">
      <span className="skeleton__sr">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton__row" style={{ width: `${100 - i * 12}%` }} />
      ))}
    </div>
  );
}
