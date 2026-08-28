import { describe, expect, it, vi } from 'vitest';
import {
  createInspectionBait,
  devtoolsGeometrySuspected,
  isVirtualCameraLabel,
  type Viewport,
} from './detectors';

/**
 * These thresholds decide whether somebody's certification attempt is marked
 * COMPROMISED and, on a STRICT paper, ended outright. The cases below are the
 * everyday things a candidate does that must never be mistaken for cheating.
 */

const laptop: Viewport = {
  outerWidth: 1512,
  innerWidth: 1512,
  outerHeight: 982,
  innerHeight: 850,
  devicePixelRatio: 2,
};

describe('isVirtualCameraLabel', () => {
  it.each([
    'OBS Virtual Camera',
    'ManyCam Virtual Webcam',
    'Snap Camera',
    'DroidCam Source 3',
    'Reincubate Camo',
    'e2eSoft VCam',
    'XSplit VCam',
  ])('flags %s', (label) => {
    expect(isVirtualCameraLabel(label)).toBe(true);
  });

  it.each([
    'FaceTime HD Camera',
    'Integrated Webcam',
    'Logitech BRIO',
    'USB2.0 HD UVC WebCam',
    'HD Pro Webcam C920',
    // The word alone is not evidence: real capture hardware ships with names
    // like this, and flagging it would void an exam over a driver string.
    'Virtual Desktop Monitor Camera Passthrough Device',
  ])('leaves %s alone', (label) => {
    expect(isVirtualCameraLabel(label)).toBe(false);
  });

  it('treats a missing label as no evidence', () => {
    // Labels are empty until camera permission is granted. An empty string is
    // "we cannot see", not "nothing to see".
    expect(isVirtualCameraLabel('')).toBe(false);
    expect(isVirtualCameraLabel(null)).toBe(false);
  });

  it('is case insensitive', () => {
    expect(isVirtualCameraLabel('obs virtual camera')).toBe(true);
    expect(isVirtualCameraLabel('OBS VIRTUAL CAMERA')).toBe(true);
  });
});

describe('devtoolsGeometrySuspected', () => {
  it('suspects a docked panel that eats the viewport width', () => {
    expect(devtoolsGeometrySuspected(laptop, { ...laptop, innerWidth: 1000 })).toBe(true);
  });

  it('suspects a panel docked to the bottom', () => {
    expect(devtoolsGeometrySuspected(laptop, { ...laptop, innerHeight: 600 })).toBe(true);
  });

  it('ignores zooming in, which shrinks the viewport identically', () => {
    // Ctrl+= at 150%: innerWidth collapses just like a docked panel, and only
    // devicePixelRatio tells the two apart. This is the case that would
    // otherwise end an exam for reading the questions at a larger size.
    expect(
      devtoolsGeometrySuspected(laptop, { ...laptop, innerWidth: 1008, devicePixelRatio: 3 }),
    ).toBe(false);
  });

  it('ignores zooming out', () => {
    expect(
      devtoolsGeometrySuspected(laptop, { ...laptop, innerWidth: 2016, devicePixelRatio: 1.5 }),
    ).toBe(false);
  });

  it('ignores the window being resized, which moves both measurements together', () => {
    const halved = { ...laptop, outerWidth: 756, innerWidth: 756 };
    expect(devtoolsGeometrySuspected(laptop, halved)).toBe(false);
  });

  it('ignores a scrollbar appearing', () => {
    expect(devtoolsGeometrySuspected(laptop, { ...laptop, innerWidth: 1497 })).toBe(false);
  });

  it('ignores no change at all', () => {
    expect(devtoolsGeometrySuspected(laptop, laptop)).toBe(false);
  });
});

describe('createInspectionBait', () => {
  it('reports the first time something reads it', () => {
    const onInspected = vi.fn();
    const bait = createInspectionBait(onInspected) as { id: string };

    expect(onInspected).not.toHaveBeenCalled();
    void bait.id;
    expect(onInspected).toHaveBeenCalledTimes(1);
  });

  it('reports once, not once per read', () => {
    // A console that re-renders the object must not multiply into a dozen
    // CRITICAL events for one violation.
    const onInspected = vi.fn();
    const bait = createInspectionBait(onInspected) as { id: string };

    void bait.id;
    void bait.id;
    void bait.id;

    expect(onInspected).toHaveBeenCalledTimes(1);
  });
});
