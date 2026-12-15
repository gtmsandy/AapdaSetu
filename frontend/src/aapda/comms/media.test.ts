import { describe, expect, it } from 'vitest';
import { checkFile, fitWithin, MAX_IMAGE_EDGE } from './media';

describe('field media rules', () => {
  it('downscales the long edge to the limit, keeps aspect, never upscales', () => {
    expect(fitWithin(4032, 3024)).toEqual({ w: MAX_IMAGE_EDGE, h: 1200 });
    expect(fitWithin(3024, 4032)).toEqual({ w: 1200, h: MAX_IMAGE_EDGE });
    expect(fitWithin(800, 600)).toEqual({ w: 800, h: 600 });
  });
  it('accepts photos and short videos, refuses big videos and other files with a reason', () => {
    expect(checkFile({ type: 'image/heic', size: 5e6 })).toBeNull();
    expect(checkFile({ type: 'video/mp4', size: 10e6 })).toBeNull();
    expect(checkFile({ type: 'video/mp4', size: 40 * 1024 * 1024 })).toMatch(/limit is 30 MB/);
    expect(checkFile({ type: 'application/pdf', size: 1000 })).toMatch(/Only photos/);
  });
});
