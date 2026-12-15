import { describe, expect, it } from 'vitest';
import { browserSuggestsLowData } from './low-data';

describe('low-data suggestion from the browser', () => {
  it('suggests on Save-Data or 2G-class links only', () => {
    expect(browserSuggestsLowData({ saveData: true })).toMatch(/Data Saver/);
    expect(browserSuggestsLowData({ effectiveType: '2g' })).toMatch(/2G/);
    expect(browserSuggestsLowData({ effectiveType: '4g' })).toBeNull();
    expect(browserSuggestsLowData(undefined)).toBeNull();
  });
});
