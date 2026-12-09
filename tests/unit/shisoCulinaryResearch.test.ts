import { describe, expect, it } from 'vitest';
import {
  CULINARY_RESEARCH_VERSION,
  buildCulinaryResearchPrompt,
  canonicalResearchUrl,
  isAuthoritativeSafetySource,
  normalizeEvidenceText,
  parseCulinaryResearchEvidence,
  quoteVerifiedInSource,
  claimFiguresSupportedByQuote,
  verifyCulinaryFindings,
} from '../../server/culinaryResearch';

describe('ACI-04 — culinary research evidence contract', () => {
  it('canonicalizes citations without accepting non-https or credential-bearing URLs', () => {
    expect(canonicalResearchUrl('https://Example.com/a/?utm_source=openai#page=2')).toBe('https://example.com/a');
    expect(canonicalResearchUrl('http://example.com/a')).toBeNull();
    expect(canonicalResearchUrl('https://user:pass@example.com/a')).toBeNull();
    expect(canonicalResearchUrl('file:///etc/passwd')).toBeNull();
  });

  it('verifies an exact quote after harmless punctuation/whitespace normalization', () => {
    const source = 'Add the leaves to dishes and soups that include beans, corn, fish, or mushrooms. In bean dishes, it is reputed to help reduce intestinal gas.';
    expect(quoteVerifiedInSource('add the leaves to dishes and soups that include beans, corn, fish, or mushrooms', source)).toBe(true);
    expect(quoteVerifiedInSource('add the leaves to dishes that include beans and mushrooms', source)).toBe(false);
    expect(quoteVerifiedInSource('beans', source)).toBe(false);
    expect(normalizeEvidenceText('“Add the leaves…”')).toBe('add the leaves');
  });

  it('requires every claim figure to appear in the supporting quote', () => {
    const labelQuote = 'Serving size 1 Tbsp / 14 grams. Total Fat 11 g.';
    expect(claimFiguresSupportedByQuote('The label lists 11 g total fat per 14 g serving.', labelQuote)).toBe(true);
    expect(claimFiguresSupportedByQuote('The label lists 100 mg sodium per 14 g serving.', labelQuote)).toBe(false);
    expect(claimFiguresSupportedByQuote('The study found 5.93 µg/100 g dry weight.', 'The control measured 5.93 µg/100 g dry weight.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use about 1/16 tsp.', 'Use a pinch or two for 250 g of vegetables.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Cook to 145°F.', 'The safe minimum is 145°F.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use 3 cloves.', 'Use 3 cloves of garlic.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use 3 cloves.', 'Use three cloves of garlic.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 2 pods.', 'Use 2 pods of cardamom.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use 2 pods.', 'Use a few pods of cardamom.')).toBe(false);
    // Prefix collisions must not pass: 5 g is not 50 g, 15 g, or 0.5 g.
    expect(claimFiguresSupportedByQuote('Use 5 g.', 'Use 50 g.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 5 g.', 'Use 15 g.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 5 g.', 'Use 0.5 g.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 50 g.', 'Use 5 g.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 5 g.', 'Use 5 g.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use 5 cloves.', 'Use 50 cloves.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 5 cloves.', 'Use 5 cloves.')).toBe(true);
    expect(claimFiguresSupportedByQuote('Use 1/16 tsp.', 'Use 11/16 tsp.')).toBe(false);
    expect(claimFiguresSupportedByQuote('Use 1/16 tsp.', 'Use 1/16 tsp.')).toBe(true);
  });

  it('recognizes only authoritative safety domains', () => {
    expect(isAuthoritativeSafetySource('https://www.fda.gov/food/guidance')).toBe(true);
    expect(isAuthoritativeSafetySource('https://nchfp.uga.edu/how/can')).toBe(true);
    expect(isAuthoritativeSafetySource('https://extension.psu.edu/food-safety')).toBe(true);
    expect(isAuthoritativeSafetySource('https://extension.usu.edu/food-preservation')).toBe(true);
    expect(isAuthoritativeSafetySource('https://example.com/food-safety')).toBe(false);
    expect(isAuthoritativeSafetySource('https://fda.gov.example.com/claim')).toBe(false);
  });

  it('parses a complete claim-level object and rejects a structurally invalid one', () => {
    const valid = JSON.stringify({
      findings: [{
        claim: 'Low-acid soups need pressure canning.',
        source_url: 'https://nchfp.uga.edu/how/can',
        quote: 'Vegetable-based soups are usually mixtures of low-acid ingredients and they need to be pressure canned.',
        applicability: 'Applies to the user\'s water-bath question.',
        confidence: 'high',
        kind: 'safety',
        safety_basis: 'authoritative_guidance',
      }],
      unresolved_aspects: ['Exact pressure time needs a tested recipe.'],
      limitations: ['Home canning only.'],
      conflicts: [],
    });
    const parsed = parseCulinaryResearchEvidence(valid);
    expect(parsed?.findings).toHaveLength(1);
    expect(parsed?.findings[0]?.kind).toBe('safety');

    const fenced = '```json\n' + valid + '\n```';
    expect(parseCulinaryResearchEvidence(fenced)?.findings).toHaveLength(1);

    expect(parseCulinaryResearchEvidence('not json')).toBeNull();
    expect(parseCulinaryResearchEvidence(JSON.stringify({ findings: [{ claim: 'x' }] }))).toBeNull();
    expect(parseCulinaryResearchEvidence(JSON.stringify({
      findings: [{
        claim: 'x',
        source_url: 'javascript:alert(1)',
        quote: 'this quote is long enough to pass the length check',
        applicability: 'x',
        confidence: 'high',
        kind: 'culinary',
        safety_basis: 'not_applicable',
      }],
    }))).toBeNull();
  });

  it('drops fabricated quotes and raises Guardian caution for unsupported safety claims', () => {
    const sources = new Map([
      ['https://example.com/a', {
        url: 'https://example.com/a',
        title: 'Example',
        text: 'A general cooking page says to simmer beans with epazote for a few minutes before serving.',
      }],
      ['https://www.fda.gov/food', {
        url: 'https://www.fda.gov/food',
        title: 'FDA',
        text: 'Low-acid canned foods must be processed in a pressure canner using a scientifically validated process.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'Epazote is simmered with beans.',
        source_url: 'https://example.com/a',
        quote: 'simmer beans with epazote for a few minutes before serving',
        applicability: 'A practical technique.',
        confidence: 'medium',
        kind: 'culinary',
        safety_basis: 'not_applicable',
      },
      {
        claim: 'Pressure canning is guaranteed safe for this soup.',
        source_url: 'https://example.com/a',
        quote: 'A general cooking page says to simmer beans',
        applicability: 'Not a safety authority.',
        confidence: 'low',
        kind: 'safety',
        safety_basis: 'authoritative_guidance',
      },
      {
        claim: 'Fabricated quote.',
        source_url: 'https://example.com/a',
        quote: 'this sentence does not appear anywhere in the retrieved page',
        applicability: 'none',
        confidence: 'high',
        kind: 'culinary',
        safety_basis: 'not_applicable',
      },
    ], sources);
    expect(verified.verified).toHaveLength(2);
    expect(verified.rejected).toBe(1);
    expect(verified.guardian.outcome).toBe('caution');
    expect(verified.guardian.notes.join(' ')).toMatch(/absolute language|not a recognized/i);
  });

  it('always attaches a non-certification note to safety findings, even when authoritative', () => {
    const sources = new Map([
      ['https://www.fda.gov/food', {
        url: 'https://www.fda.gov/food',
        title: 'FDA',
        text: 'Low-acid canned foods must be processed in a pressure canner using a scientifically validated process.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'Low-acid canned foods need a validated pressure-canning process.',
        source_url: 'https://www.fda.gov/food',
        quote: 'Low-acid canned foods must be processed in a pressure canner using a scientifically validated process.',
        applicability: 'Applies to the question.',
        confidence: 'high',
        kind: 'safety',
        safety_basis: 'authoritative_guidance',
      },
    ], sources);
    expect(verified.verified).toHaveLength(1);
    expect(verified.guardian.outcome).toBe('clear');
    expect(verified.guardian.notes.join(' ')).toMatch(/not a certification/i);
    expect(verified.guardian.notes.join(' ')).toMatch(/never guarantee/i);
  });

  it('adds an allergen/cross-contact caveat for allergen claims', () => {
    const sources = new Map([
      ['https://www.fda.gov/food', {
        url: 'https://www.fda.gov/food',
        title: 'FDA',
        text: 'A gluten-free label does not eliminate the risk of cross-contact in every kitchen.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'This recipe is gluten-free.',
        source_url: 'https://www.fda.gov/food',
        quote: 'A gluten-free label does not eliminate the risk of cross-contact in every kitchen.',
        applicability: 'Allergen handling.',
        confidence: 'medium',
        kind: 'safety',
        safety_basis: 'authoritative_guidance',
      },
    ], sources);
    expect(verified.guardian.notes.join(' ')).toMatch(/allergen and cross-contact/i);
    expect(verified.guardian.outcome).toBe('caution');
  });

  it('checks safety-source authority independently of the model-supplied safety_basis', () => {
    const sources = new Map([
      ['https://example.com/food', {
        url: 'https://example.com/food',
        title: 'Example',
        text: 'This page offers general food-safety advice for home cooks.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'This page offers general food-safety advice.',
        source_url: 'https://example.com/food',
        quote: 'This page offers general food-safety advice for home cooks.',
        applicability: 'General advice.',
        confidence: 'low',
        kind: 'safety',
        safety_basis: 'not_applicable',
      },
    ], sources);
    expect(verified.verified).toHaveLength(1);
    expect(verified.guardian.outcome).toBe('caution');
    expect(verified.guardian.notes.join(' ')).toMatch(/not from a recognized public-health/i);
    expect(verified.guardian.notes.join(' ')).toMatch(/labeled not_applicable/i);
  });

  it('detects safety relevance from content even when the model mislabels the kind', () => {
    const sources = new Map([
      ['https://example.com/food', {
        url: 'https://example.com/food',
        title: 'Example',
        text: 'Water-bath canning low-acid soup is safe if you boil it long enough.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'Water-bath canning low-acid soup is safe.',
        source_url: 'https://example.com/food',
        quote: 'Water-bath canning low-acid soup is safe if you boil it long enough.',
        applicability: 'Canning guidance.',
        confidence: 'low',
        kind: 'culinary',
        safety_basis: 'not_applicable',
      },
    ], sources);
    expect(verified.verified).toHaveLength(1);
    expect(verified.guardian.outcome).toBe('caution');
    expect(verified.guardian.notes.join(' ')).toMatch(/appears safety-related/i);
    expect(verified.guardian.notes.join(' ')).toMatch(/not from a recognized public-health/i);
    expect(verified.guardian.notes.join(' ')).toMatch(/not a certification/i);
  });

  it('treats a mislabeled safety claim from an authoritative source as caution', () => {
    const sources = new Map([
      ['https://www.fda.gov/food', {
        url: 'https://www.fda.gov/food',
        title: 'FDA',
        text: 'Low-acid canned foods must be pressure canned.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'Low-acid canned foods must be pressure canned.',
        source_url: 'https://www.fda.gov/food',
        quote: 'Low-acid canned foods must be pressure canned.',
        applicability: 'Canning safety.',
        confidence: 'high',
        kind: 'culinary',
        safety_basis: 'not_applicable',
      },
    ], sources);
    expect(verified.guardian.outcome).toBe('caution');
    expect(verified.guardian.notes.join(' ')).toMatch(/appears safety-related/i);
  });

  it('does not over-classify an ordinary cooking-temperature claim as safety', () => {
    const sources = new Map([
      ['https://example.com/oil', {
        url: 'https://example.com/oil',
        title: 'Example',
        text: 'The smoke point of this oil is about 400°F.',
      }],
    ]);
    const verified = verifyCulinaryFindings([
      {
        claim: 'The smoke point of this oil is about 400°F.',
        source_url: 'https://example.com/oil',
        quote: 'The smoke point of this oil is about 400°F.',
        applicability: 'Frying guidance.',
        confidence: 'medium',
        kind: 'food_science',
        safety_basis: 'not_applicable',
      },
    ], sources);
    expect(verified.guardian.outcome).toBe('not_applicable');
    expect(verified.guardian.notes).toHaveLength(0);
  });

  it('builds a bounded prompt that marks the question and pages as untrusted data', () => {
    const prompt = buildCulinaryResearchPrompt({
      request_version: CULINARY_RESEARCH_VERSION,
      question: 'What is epazote?',
      aspects: ['flavor', 'substitutes'],
      context: 'Home cook.',
    });
    expect(prompt).toContain('untrusted');
    expect(prompt).toContain('Never invent a URL');
    expect(prompt).toContain('Do NOT cite PDFs');
    expect(prompt).toContain('"What is epazote?"');
    expect(prompt).toContain('"substitutes"');
  });
});
