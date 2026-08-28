import { describe, expect, it } from 'vitest';
import {
  checkConnection,
  checksFor,
  judgeAlone,
  judgeCamera,
  judgeDisplays,
  judgeFace,
} from './systemCheck';

/**
 * These decide whether somebody is allowed to start their exam, so the cases
 * that matter are the ones where refusing would be wrong: a blink, a colleague
 * walking past, a browser that cannot answer the question at all.
 */

describe('checksFor', () => {
  it('shows one line for an unmonitored paper', () => {
    // A gate listing four green ticks that were never really tested teaches
    // candidates that the gate means nothing.
    expect(checksFor({}).map((c) => c.id)).toEqual(['connection']);
  });

  it('adds the camera checks only when the profile watches a camera', () => {
    const ids = checksFor({ requireCamera: true, detectFacePresence: true }).map((c) => c.id);
    expect(ids).toEqual(['connection', 'camera', 'face', 'alone']);
  });

  it('blocks on displays only when the policy says BLOCK', () => {
    const record = checksFor({ secondScreenPolicy: 'RECORD' }).find((c) => c.id === 'display');
    const block = checksFor({ secondScreenPolicy: 'BLOCK' }).find((c) => c.id === 'display');
    expect(record?.blocking).toBe(false);
    expect(block?.blocking).toBe(true);
    // IGNORE does not even show the line.
    expect(checksFor({ secondScreenPolicy: 'IGNORE' }).some((c) => c.id === 'display')).toBe(false);
  });
});

describe('checkConnection', () => {
  it('passes a reachable server', async () => {
    expect(await checkConnection(async () => undefined)).toMatchObject({ state: 'pass' });
  });

  it('fails when the server cannot be reached', async () => {
    const result = await checkConnection(async () => {
      throw new Error('offline');
    });
    expect(result.state).toBe('fail');
    expect(result.detail).toMatch(/network/i);
  });

  it('takes the median, so one slow probe does not condemn the connection', async () => {
    // A burst on a shared office network catches the truth as often as it
    // catches a blip; telling somebody their network is bad sends them to IT
    // for nothing.
    let call = 0;
    const result = await checkConnection(async () => {
      call += 1;
      if (call === 1) await new Promise((r) => setTimeout(r, 1400));
    });
    expect(result.state).toBe('pass');
  });
});

describe('judgeCamera', () => {
  it('fails when permission was refused', () => {
    expect(judgeCamera(null).state).toBe('fail');
  });

  it('fails a camera that was allowed but sends no picture', () => {
    // A closed lens shutter grants access happily and delivers black forever.
    const result = judgeCamera({ label: 'Integrated Webcam', live: false });
    expect(result.state).toBe('fail');
    expect(result.detail).toMatch(/lens cover/i);
  });

  it('fails a virtual camera', () => {
    expect(judgeCamera({ label: 'OBS Virtual Camera', live: true }).state).toBe('fail');
  });

  it('passes a real one', () => {
    expect(judgeCamera({ label: 'Integrated Webcam', live: true })).toMatchObject({
      state: 'pass',
    });
  });
});

describe('judgeFace', () => {
  it('passes somebody who blinked through half the window', () => {
    // The model drops faces on a blink, a turn, or bad light. Requiring a clean
    // sweep fails people sitting perfectly still.
    expect(judgeFace({ framesWithFace: 12, framesWithCrowd: 0, totalFrames: 20 }).state).toBe(
      'pass',
    );
  });

  it('fails an empty chair', () => {
    expect(judgeFace({ framesWithFace: 0, framesWithCrowd: 0, totalFrames: 20 }).state).toBe(
      'fail',
    );
  });

  it('warns rather than blocks when the model could not run at all', () => {
    // Unanswerable is not the same as failed, and a browser that cannot load
    // the model must not be treated as a candidate hiding from the camera.
    expect(judgeFace({ framesWithFace: 0, framesWithCrowd: 0, totalFrames: 0 }).state).toBe('warn');
  });
});

describe('judgeAlone', () => {
  it('ignores somebody walking past behind the desk', () => {
    expect(judgeAlone({ framesWithFace: 20, framesWithCrowd: 3, totalFrames: 20 }).state).toBe(
      'pass',
    );
  });

  it('fails a second person who is actually sitting there', () => {
    expect(judgeAlone({ framesWithFace: 20, framesWithCrowd: 14, totalFrames: 20 }).state).toBe(
      'fail',
    );
  });
});

describe('judgeDisplays', () => {
  it('passes a single screen whatever the policy', () => {
    expect(judgeDisplays(false, 'BLOCK')).toMatchObject({ state: 'pass' });
  });

  it('blocks a second screen under BLOCK and only warns under RECORD', () => {
    expect(judgeDisplays(true, 'BLOCK').state).toBe('fail');
    expect(judgeDisplays(true, 'RECORD').state).toBe('warn');
    expect(judgeDisplays(true, 'WARN').state).toBe('warn');
  });

  it('does not pass a question the browser cannot answer', () => {
    expect(judgeDisplays(undefined, 'BLOCK').state).toBe('warn');
  });
});
