import { describe, expect, it } from 'vitest';
import { scoreBoxClass } from '../src/components/ui';
import { chartTooltipStyle } from '../src/lib/theme';

describe('UI contrast and theme helpers (#48)', () => {
  it('scoreBoxClass bruker mørk tekst på lyse piller i begge tema', () => {
    expect(scoreBoxClass('load', 2)).toContain('text-[#0c1826]');
    expect(scoreBoxClass('load', 2)).not.toContain('dark:text-white');
    expect(scoreBoxClass('sleep', 8)).toContain('text-[#0c1826]');
    expect(scoreBoxClass('sleep', 8)).not.toContain('dark:text-white');
    expect(scoreBoxClass('nutrition', 6)).toContain('text-[#0c1826]');
    expect(scoreBoxClass('pain', 2)).toContain('text-[#0c1826]');
    expect(scoreBoxClass('pain', 8)).toContain('text-white');
  });

  it('chartTooltipStyle returnerer gyldig CSS rgb(... / alpha) border', () => {
    const style = chartTooltipStyle();
    expect(style.border).toMatch(/^1px solid rgb\(\d+ \d+ \d+ \/ 0\.\d+\)$/);
  });
});
