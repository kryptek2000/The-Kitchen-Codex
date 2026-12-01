import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');

function relativeImports(file: string): string[] {
  const source = readFileSync(resolve(ROOT, file), 'utf8');
  const imports = new Set<string>();
  const pattern = /from\s+['"](\.[^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    imports.add(match[1].replace(/\.(?:js|ts|tsx)$/, ''));
  }
  return [...imports];
}

function hasCycle(graph: Map<string, string[]>): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function visit(node: string): boolean {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const next of graph.get(node) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  }

  return [...graph.keys()].some(visit);
}

describe('ARC-1A dependency direction', () => {
  it('keeps KitchenQuery semantics below intent and interpreter with no runtime cycle', () => {
    const semantics = './kitchenQuerySemantics';
    const intent = './kitchenIntent';
    const interpreter = './kitchenQueryInterpreter';

    expect(relativeImports('src/utils/kitchenQuerySemantics.ts')).not.toContain(intent);
    expect(relativeImports('src/utils/kitchenQuerySemantics.ts')).not.toContain(interpreter);

    const intentImports = relativeImports('src/utils/kitchenIntent.ts');
    expect(intentImports).toContain(semantics);
    expect(intentImports).not.toContain(interpreter);

    const interpreterImports = relativeImports('src/utils/kitchenQueryInterpreter.ts');
    expect(interpreterImports).toContain(semantics);
    expect(interpreterImports).toContain(intent);

    const graph = new Map<string, string[]>([
      [semantics, []],
      [intent, [semantics]],
      [interpreter, [semantics, intent]],
    ]);
    expect(hasCycle(graph)).toBe(false);
  });

  it('keeps Basic Nutrition contracts below the implementation and facade', () => {
    const types = './basicNutritionTypes';
    const catalog = './catalogBasicNutrition';
    const facade = './basicNutrition';

    const typeImports = relativeImports('src/application/basicNutritionTypes.ts');
    expect(typeImports).not.toContain(facade);
    expect(typeImports).not.toContain(catalog);

    const catalogImports = relativeImports('src/application/catalogBasicNutrition.ts');
    expect(catalogImports).toContain(types);
    expect(catalogImports).not.toContain(facade);

    const facadeImports = relativeImports('src/application/basicNutrition.ts');
    expect(facadeImports).toContain(types);
    expect(facadeImports).toContain(catalog);

    const graph = new Map<string, string[]>([
      [types, []],
      [catalog, [types]],
      [facade, [types, catalog]],
    ]);
    expect(hasCycle(graph)).toBe(false);
  });
});
