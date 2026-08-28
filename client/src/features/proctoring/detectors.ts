/**
 * The two signals that need no camera model and no server call.
 *
 * Both `DEVTOOLS_OPEN` and `VIRTUAL_CAMERA` are CRITICAL in the contract, and
 * the STRICT profile auto-submits on a CRITICAL event. A false positive here
 * does not annoy somebody — it ends their certification exam. So both
 * detectors are built to be *specific* rather than sensitive: they will miss
 * cases rather than accuse anybody, and every judgement below is pure so the
 * threshold that could cost somebody a qualification is testable.
 */

/**
 * Distinctive product names, not generic words.
 *
 * `virtual` alone would be tempting and wrong: plenty of legitimate capture
 * hardware ships with "Virtual" in its driver name, and a webcam that merely
 * *exists* on the machine is not evidence of anything. What is evidence is the
 * feed we are actually receiving coming from one of these.
 */
const VIRTUAL_CAMERA_PRODUCTS = [
  'obs virtual',
  'obs-camera',
  'manycam',
  'xsplit',
  'splitcam',
  'altercam',
  'snap camera',
  'droidcam',
  'epoccam',
  'reincubate camo',
  'iriun',
  'e2esoft',
  'vcam',
  'camtwist',
  'ndi video',
  'vmix',
  'streamlabs',
  'youcam',
  'unity video capture',
  'v4l2loopback',
  'fake webcam',
  'virtual camera',
  'virtual webcam',
] as const;

/**
 * Whether the feed we are receiving is synthetic.
 *
 * Matches the label of the *active* track, never the device list. Having OBS
 * installed is not cheating; sitting an exam through it is.
 */
export function isVirtualCameraLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  const normalised = label.toLowerCase();
  return VIRTUAL_CAMERA_PRODUCTS.some((product) => normalised.includes(product));
}

export interface Viewport {
  outerWidth: number;
  innerWidth: number;
  outerHeight: number;
  innerHeight: number;
  devicePixelRatio: number;
}

/**
 * Docking developer tools shrinks the viewport inside an unchanged window. So
 * does zooming, and so does opening a browser side panel — which is why this
 * function's answer is only ever a *suspicion* that gates a confirmation probe,
 * never an event on its own.
 */
const CHROME_GROWTH_PX = 120;

export function devtoolsGeometrySuspected(baseline: Viewport, current: Viewport): boolean {
  // Browser zoom changes devicePixelRatio; docking a panel does not. Without
  // this line a candidate pressing Ctrl+= is indistinguishable from one opening
  // the inspector, and on a STRICT paper that difference is their result.
  if (Math.abs(current.devicePixelRatio - baseline.devicePixelRatio) > 0.01) return false;

  const sideGrowth =
    current.outerWidth - current.innerWidth - (baseline.outerWidth - baseline.innerWidth);
  const bottomGrowth =
    current.outerHeight - current.innerHeight - (baseline.outerHeight - baseline.innerHeight);

  return sideGrowth > CHROME_GROWTH_PX || bottomGrowth > CHROME_GROWTH_PX;
}

/**
 * Bait for the confirmation probe.
 *
 * The getter on `id` fires only when something formats this element for
 * display — which in a browser means an inspector is rendering it. That is a
 * fact about the environment rather than a measurement of it, so unlike the
 * geometry above it does not false-positive on zoom, a side panel, or a
 * candidate who simply has a narrow window.
 *
 * It can be missed: developer tools open on a panel other than the console may
 * never format the object. A missed signal costs a reviewer one flag. A false
 * one costs a candidate their exam, so this is the trade we want.
 */
export function createInspectionBait(onInspected: () => void): unknown {
  // An element rather than a plain object: developer tools render elements
  // eagerly, where a plain object's getters are shown collapsed and only run
  // when somebody clicks them. Outside a browser there is nothing to render
  // and the bait is inert — which is what makes the getter contract testable.
  const bait: object = typeof document === 'undefined' ? {} : document.createElement('img');
  let fired = false;
  Object.defineProperty(bait, 'id', {
    get() {
      if (!fired) {
        fired = true;
        onInspected();
      }
      return '';
    },
  });
  return bait;
}
