import { useMemo, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAccess, useAuth } from '@crystal/auth/react';
import { AppIcon, Badge } from '@crystal/ui';
import { navigationFor, sectionFor } from '../navigation';

/**
 * The application shell: brand and navigation on the left, context and identity
 * across the top.
 *
 * This is the Crystal One sub-application layout the Skill Matrix already ships
 * — sidebar, pill-shaped application name, section label, user at the right —
 * and matching it is the point. Users move between six applications behind one
 * login; if each picks its own chrome, the platform stops reading as one product
 * (DESIGN-SYSTEM.md, "For sub-application teams").
 *
 * The kit's §7 diagram shows the *platform dashboard*, which has no sidebar
 * because a card grid is its navigation. Inside an application with a dozen
 * screens that does not hold, and the kit says as much of the Admin Portal:
 * genuine hierarchical navigation gets a sidebar. So every value here is a
 * token, and nothing is invented that `@crystal/ui` already exports.
 *
 * Empty groups disappear rather than rendering a heading over nothing, which is
 * how a trainee's sidebar ends up as two entries and a director's as ten.
 *
 * ── The rail ──
 *
 * At rest the sidebar is a 64px rail of icons and expands to its full width when
 * the pointer is over it, floating *above* the page rather than pushing it. That
 * last part is the whole trick: a sidebar that widens the layout on hover reflows
 * the page under the cursor, so whatever somebody was about to click moves out
 * from under them.
 *
 * It is pure CSS — hover and `:focus-within`, with an open delay so brushing past
 * the edge on the way somewhere else does not throw a panel open. No state, no
 * effect, nothing to get out of sync with the route.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { can } = useAccess();
  const { pathname } = useLocation();

  const groups = useMemo(() => navigationFor(can), [can]);
  const section = sectionFor(pathname, groups);

  return (
    <div className="shell">
      <a className="shell__skip" href="#main">
        Skip to content
      </a>

      <aside className="shell__side" aria-label="Assessment Engine">
        {/* The aside stretches to the full grid height so its rule and fill
            reach the bottom of the page; only this inner block is sticky. The
            other way round — a sticky `100vh` aside — adds its own height to
            whatever sits above it and gives the page a scrollbar it does not
            need. */}
        <div className="shell__sidefix">
          {/* The mark rather than the full logo: DESIGN-SYSTEM.md §1 assigns
              `crystalts_favicon.png` to exactly this — the compact header — and
              the wordmark would be clipped to nonsense in a 64px rail. Built
              here rather than in the shim because `@crystal/ui` exports only
              `CrystalLogo`, and inventing a second export there is the
              divergence that turns integration into a rewrite.

              Links to the platform, not to this application's own dashboard:
              the mark is Crystal One's, and somebody clicking it expects the
              front door. */}
          <a className="shell__brand" href="/" aria-label="Crystal One">
            <img
              className="shell__mark"
              src={`${import.meta.env.BASE_URL}crystalts_favicon.png`}
              alt=""
              width={40}
              height={40}
            />
          </a>

          <nav className="shell__nav" aria-label="Sections">
            {groups.map((group, i) => (
              <div className="shell__group" key={group.label ?? `group-${i}`}>
                {group.label ? <p className="shell__grouplabel">{group.label}</p> : null}
                {group.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/'}
                    className={({ isActive }) => `shell__link ${isActive ? 'shell__link--on' : ''}`}
                    title={item.description}
                  >
                    <span className="shell__icon" aria-hidden="true">
                      <AppIcon name={item.icon} size={17} />
                    </span>
                    <span className="shell__linktext">{item.title}</span>
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>
        </div>
      </aside>

      <header className="shell__top">
        {/* The pill is the application's name in the platform's own idiom —
            the same control the shell uses to say which of the six you are in. */}
        <span className="shell__app">Assessment Engine</span>
        {section ? (
          <>
            <span className="shell__sep" aria-hidden="true" />
            <span className="shell__where">{section.title}</span>
          </>
        ) : null}

        <div className="shell__spacer" />

        {user?.isImpersonated ? <Badge tone="warning">Impersonating</Badge> : null}
        {user ? (
          <span className="shell__user">
            <span className="shell__avatar" aria-hidden="true">
              {initials(user.name)}
            </span>
            <span className="shell__username">{user.name}</span>
          </span>
        ) : null}
      </header>

      <main className="shell__main" id="main">
        {children}
      </main>
    </div>
  );
}

/** "Shashank Gupta" → "SG". One letter when there is only one word. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] : undefined;
  return `${first}${last ?? ''}`.toUpperCase();
}
