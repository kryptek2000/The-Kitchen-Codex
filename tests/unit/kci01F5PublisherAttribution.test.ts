import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { grabRecipeFromWeb, extractPhotographerNames } from '../../server/recipeGrabber';

describe('KCI-01-F5 publisher-aware attribution', () => {
  it('does not treat Bon Appétit photographer credits as recipe authorship', async () => {
    const html = readFileSync('/home/bandit/.local/share/opencode/tool-output/tool_2a8a9edd5001drfdjoGCTO0OV0', 'utf8');
    const result = await grabRecipeFromWeb({ url: 'https://www.bonappetit.com/recipe/perfect-porterhouse-steak', html });
    expect(result.author).toBe('Bobby Flay');
    expect(result.authorEvidence).toEqual([{ name: 'Bobby Flay', source: 'json_ld_author' }, { name: 'Bobby Flay', source: 'meta_author' }]);
    expect(result.authorEvidence?.some((entry) => /Peden/i.test(entry.name))).toBe(false);
  });

  it('extracts explicit photography credits from visible text', () => {
    expect(extractPhotographerNames('Recipe by Bobby Flay\nPhotography by Peden + Munk')).toContain('Peden + Munk');
  });
});