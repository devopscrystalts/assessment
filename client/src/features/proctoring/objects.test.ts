import { describe, expect, it } from 'vitest';
import { describeDevices, devicesInFrame, peopleInFrame, type ObjectDetection } from './objects';

/**
 * A device in frame is the strongest single accusation this application can
 * make, so the cases that matter are the ones where making it would be wrong: a
 * low-confidence box, a speck in the background, a keyboard on the desk.
 */

function det(categoryName: string, score = 0.8, area = 0.1): ObjectDetection {
  return { categoryName, score, area };
}

describe('devicesInFrame', () => {
  it('names a phone in plain words, not as a COCO label', () => {
    // "cell phone" is a label from a dataset. A candidate reads what we write.
    expect(devicesInFrame([det('cell phone')])).toEqual(['a phone']);
  });

  it('catches a phone the model has labelled a remote', () => {
    // EfficientDet routinely calls a phone held in a hand a remote control.
    // Leaving that class off cost most of the recall on the case this exists
    // for, and a TV remote during an exam is not innocent either.
    expect(devicesInFrame([det('remote')])).toEqual(['a handheld device']);
  });

  it('ignores the things that are meant to be on a desk', () => {
    const desk = [det('keyboard'), det('mouse'), det('cup'), det('book'), det('chair')];
    expect(devicesInFrame(desk)).toEqual([]);
  });

  it('does not report a monitor on the back wall', () => {
    // COCO calls monitors "tv". An office with a screen behind the candidate is
    // not a cheating candidate, and a genuine second display is caught properly
    // by the display check instead.
    expect(devicesInFrame([det('tv')])).toEqual([]);
  });

  it('catches a phone at the confidence a real one actually scores', () => {
    // Measured on a laptop webcam at 640×480: a phone held up came back at
    // 0.32–0.34, occupying 1.3%–2.1% of the frame. The first version of this
    // demanded 0.45 and 1.5%, so it saw the phone every frame and threw it away.
    expect(devicesInFrame([det('cell phone', 0.33, 0.013)])).toEqual(['a phone']);
  });

  it('will not accuse anybody on a box the model is guessing at', () => {
    expect(devicesInFrame([det('cell phone', 0.15)])).toEqual([]);
  });

  it('ignores a speck in the background', () => {
    // A phone anywhere near the candidate fills far more of the frame than this.
    expect(devicesInFrame([det('cell phone', 0.9, 0.002)])).toEqual([]);
  });

  it('counts one phone once, however many boxes land on it', () => {
    expect(devicesInFrame([det('cell phone'), det('cell phone')])).toEqual(['a phone']);
  });

  it('accepts a detection whose box the model did not give', () => {
    expect(devicesInFrame([{ categoryName: 'cell phone', score: 0.7 }])).toEqual(['a phone']);
  });
});

describe('peopleInFrame', () => {
  it('sees somebody standing behind the candidate', () => {
    // The case the face landmarker misses entirely: a person with their back or
    // profile to the camera has no face for it to find.
    expect(peopleInFrame([det('person'), det('person')])).toBe(2);
  });

  it('does not count a low-confidence box as a person', () => {
    expect(peopleInFrame([det('person'), det('person', 0.3)])).toBe(1);
  });
});

describe('describeDevices', () => {
  it('reads as a sentence rather than a list', () => {
    expect(describeDevices(['a phone'])).toBe('a phone');
    expect(describeDevices(['a phone', 'another laptop'])).toBe('a phone and another laptop');
    expect(describeDevices([])).toBe('');
  });
});
