/**
 * Everywhere this application can be navigated to, in one list.
 *
 * The sidebar, the dashboard's launcher tiles and the topbar's "where am I"
 * label are three views of the same thing, and when they were three separate
 * arrays they drifted: a screen added to the dashboard was reachable but
 * invisible in the sidebar, and the topbar showed the wrong name for it.
 *
 * Visibility is a permission, evaluated once here. A capability the user does
 * not hold is **absent** — not greyed out, not behind a padlock (RBAC.md §5).
 * That is a product requirement rather than a style choice: a lock icon tells
 * somebody exactly what they are missing and who to pester for it.
 */

export interface NavItem {
  to: string;
  /** A Lucide glyph name, resolved through `AppIcon`. */
  icon: string;
  title: string;
  /** Shown as the tile's tooltip, and nowhere else — nobody reads a launcher. */
  description: string;
  /** The permission that gates the screen, matching the route guard in App.tsx. */
  permission: string | null;
  /** False for the dashboard itself, which would otherwise tile to itself. */
  tile: boolean;
}

export interface NavGroup {
  /** Absent on the first group: a heading above "Overview" is noise. */
  label?: string;
  items: NavItem[];
}

const GROUPS: NavGroup[] = [
  {
    items: [
      {
        to: '/',
        icon: 'LayoutDashboard',
        title: 'Overview',
        description: 'Where the programme stands right now.',
        permission: null,
        tile: false,
      },
      {
        to: '/assessments',
        icon: 'ClipboardCheck',
        title: 'Your assessments',
        description: 'Sit an assessment, resume one in progress, and see how you have done.',
        permission: 'assessment.attempt.take',
        tile: true,
      },
    ],
  },
  {
    label: 'Authoring',
    items: [
      {
        to: '/questions',
        icon: 'Library',
        title: 'Question bank',
        description:
          'Author questions once and reuse them across assessments. Import in bulk from a CSV.',
        permission: 'assessment.question.read',
        tile: true,
      },
      {
        to: '/papers',
        icon: 'FileText',
        title: 'Papers',
        description:
          'Compose questions into an assessment, set the time limit and pass mark, and publish it.',
        // `question.read`, not the catalogue read every candidate holds: this
        // screen shows what is *on* a paper.
        permission: 'assessment.question.read',
        tile: true,
      },
      {
        to: '/sessions',
        icon: 'CalendarClock',
        title: 'Sessions',
        description:
          'Schedule a sitting of a paper, decide who is in it, and set how many sit at once.',
        permission: 'assessment.batch.read',
        tile: true,
      },
    ],
  },
  {
    label: 'Delivery',
    items: [
      {
        to: '/live',
        icon: 'Eye',
        title: 'Live sittings',
        description: 'Watch assessments in progress, with the integrity signals as they arrive.',
        permission: 'assessment.proctoring.monitor',
        tile: true,
      },
      {
        to: '/reviews',
        icon: 'Stamp',
        title: 'Review queue',
        description:
          'Results waiting for your signature. Free-text answers are never final until a person confirms the mark.',
        permission: 'assessment.review.read',
        tile: true,
      },
      {
        to: '/results',
        icon: 'ChartNoAxesColumn',
        title: 'Results',
        description: 'Outcomes across everyone who has sat an assessment.',
        permission: 'assessment.attempt.read_all',
        tile: true,
      },
    ],
  },
  {
    label: 'Administration',
    items: [
      {
        to: '/proctoring-profiles',
        icon: 'ShieldCheck',
        title: 'Proctoring profiles',
        description:
          'The four rigor tiers and their thresholds. LIGHT runs entirely in the browser and costs nothing per attempt.',
        // The thresholds are the marking scheme for integrity — not something to
        // show the people being marked by it.
        permission: 'assessment.proctoring.read',
        tile: true,
      },
      {
        to: '/providers',
        icon: 'Cpu',
        title: 'AI providers',
        description:
          'Switch speech, language and vision providers by configuration, with an ordered fallback chain.',
        permission: 'assessment.provider.manage',
        tile: true,
      },
      {
        to: '/status',
        icon: 'Activity',
        title: 'System status',
        description: 'Database and provider health for this application.',
        permission: null,
        tile: true,
      },
    ],
  },
];

/** The groups this user can actually reach, with empty groups dropped. */
export function navigationFor(can: (permission: string) => boolean): NavGroup[] {
  return GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.permission === null || can(item.permission)),
  })).filter((group) => group.items.length > 0);
}

/** Flattened, for the dashboard's launcher grid. */
export function tilesFor(groups: NavGroup[]): NavItem[] {
  return groups.flatMap((g) => g.items).filter((i) => i.tile);
}

/**
 * Which navigation entry a URL belongs to.
 *
 * Longest match wins, so `/attempts/:id/review` is not claimed by `/`. Screens
 * with no entry of their own — the exam runner, a single review — are matched by
 * the prefix they were reached from, which is what a breadcrumb should say.
 */
export function sectionFor(pathname: string, groups: NavGroup[]): NavItem | undefined {
  const items = groups.flatMap((g) => g.items);
  const matched = items
    .filter((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))
    .sort((a, b) => b.to.length - a.to.length)[0];
  if (matched) return matched;

  // A single attempt has no entry of its own but plainly belongs under the list
  // it was opened from, and a candidate reading their marked paper back should
  // not see the label above it go blank.
  if (pathname.startsWith('/attempts/')) return items.find((i) => i.to === '/assessments');
  return undefined;
}
