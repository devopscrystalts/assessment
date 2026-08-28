/**
 * Integrity events, in words a person can act on.
 *
 * Shared between the live board and the results table on purpose: the same event
 * must not be "looked away" on one screen and "gaze away" on another, or two
 * people comparing notes are comparing different vocabularies.
 *
 * Not the raw enum names — somebody reading `HEAD_POSE_EXTREME` has to translate
 * before they can act, and both screens are meant to be scannable.
 */

export const EVENT_PHRASE: Record<string, string> = {
  FACE_ABSENT: 'left the camera',
  FACE_MULTIPLE: 'another person in frame',
  FACE_MISMATCH: 'not the enrolled candidate',
  GAZE_AWAY: 'looked away',
  HEAD_POSE_EXTREME: 'turned away',
  TAB_BLUR: 'left the tab',
  FULLSCREEN_EXIT: 'left full screen',
  DEVTOOLS_OPEN: 'developer tools',
  COPY_PASTE: 'copy or paste',
  VIRTUAL_CAMERA: 'virtual camera',
  SECOND_SCREEN: 'a second monitor',
  DEVICE_IN_FRAME: 'a phone or device on camera',
  SECOND_VOICE: 'second voice',
  SCREENSHARE_STOPPED: 'stopped sharing their screen',
  BACKGROUND_NOISE: 'background noise',
  NETWORK_DROP: 'lost connection',
  MANUAL_FLAG: 'supervisor note',
};

export interface Breakdown {
  type: string;
  count: number;
  penalty: number;
}

export function phraseFor(type: string): string {
  return EVENT_PHRASE[type] ?? type.toLowerCase().replace(/_/g, ' ');
}

/**
 * The signals that cost the most, in words.
 *
 * Capped rather than exhaustive: a row listing nine event types is a row nobody
 * reads. `limit` is the caller's, because a table cell and a detail panel have
 * very different amounts of room.
 */
export function reasonFrom(breakdown: readonly Breakdown[], limit = 2): string {
  if (breakdown.length === 0) return 'Nothing recorded';
  const shown = breakdown
    .slice(0, limit)
    .map((b) => `${phraseFor(b.type)} ×${b.count}`)
    .join(', ');
  const rest = breakdown.length - limit;
  return rest > 0 ? `${shown}, +${rest} more` : shown;
}
