import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

/**
 * SCR-01-F3 realistic long conversational recipe proposal.
 *
 * This fixture is intentionally well beyond the legacy 1,200-character
 * per-message history truncation (the recipe is roughly 3,400 characters) and
 * carries ingredient groups, quantities, yield and nine complete instruction
 * steps. The rolling, slicing and serving steps sit near the end, so a
 * truncated prompt cannot satisfy the provider-bound assertions.
 */
export const LONG_SUSHI_RECIPE = `# California-Style Sushi Rolls

Yield: Makes 4 rolls (about 32 pieces), serves 4 to 6

A complete, reliable recipe for California-style sushi rolls with seasoned
short-grain rice, sweet crab, creamy avocado and crisp cucumber. The rolls are
assembled with a bamboo mat and sliced cleanly with a sharp, damp knife.

## Ingredients

#### For the seasoned sushi rice
- 2 cups short-grain sushi rice
- 2 cups cold water
- 3 tbsp rice vinegar
- 1 tbsp granulated sugar
- 1 tsp fine sea salt

#### For the fillings
- 4 toasted nori sheets
- 1 pound cooked lump crab meat, picked over for shells and flaked
- 1 ripe avocado, pitted, peeled and cut into thin 1 cm strips
- 1/2 English cucumber, seeded and cut into long thin matchsticks
- 2 tbsp Japanese-style mayonnaise
- 1 tsp freshly squeezed lemon juice
- 1 tsp toasted sesame seeds (optional)

#### Equipment and accompaniments
- Bamboo rolling mat (makisu)
- Sharp chef's knife
- Small bowl of water with 1 tbsp rice vinegar
- Soy sauce, wasabi and pickled ginger, for serving

## Method

1. Rinse the rice in a fine-mesh strainer under cool running water, gently rubbing the grains until the water runs mostly clear. Drain thoroughly for 10 minutes so the grains absorb the right amount of water and the rice cooks evenly.
2. Combine the drained rice and 2 cups cold water in a medium heavy-bottomed saucepan. Bring to a boil over medium-high heat, stir once, cover tightly and reduce heat to low. Cook for 15 minutes without lifting the lid, then remove from heat and let steep covered for 10 minutes.
3. While the rice rests, warm the rice vinegar, sugar and salt in a small saucepan over low heat, stirring just until dissolved. Transfer the rice to a wide shallow bowl, sprinkle with the vinegar mixture and fold gently with a rice paddle until glossy and cooled to body temperature.
4. In a small bowl, whisk the Japanese-style mayonnaise with the lemon juice. Gently fold half of this mixture into the flaked crab meat, keeping the crab in tender pieces; reserve the rest for drizzling over the finished rolls.
5. Place the bamboo mat flat on the counter and lay one nori sheet shiny side down. With damp fingers, spread a quarter of the cooled rice evenly over the nori, leaving a 2 cm border along the far edge and pressing gently so the layer holds together.
6. Arrange a quarter of the crab, avocado and cucumber in a neat line across the lower third of the rice, parallel to the near edge. Do not overfill the roll or the filling will push out when sliced.
7. Roll firmly: lift the near edge of the mat and fold it over the filling, tuck the edge gently into the rice, then continue rolling forward with steady even pressure until the seam is sealed. Repeat with the remaining nori, rice and fillings to make four rolls.
8. To slice, dip the sharp chef's knife in the vinegar water and wipe it dry between cuts. Cut each roll in half crosswise, then cut each half into four equal pieces with a single clean sawing motion rather than pressing down. Arrange the 32 pieces cut-side up on a chilled platter.
9. Drizzle the reserved lemon mayonnaise lightly over the rolls, scatter with toasted sesame seeds if using, and serve immediately with soy sauce, wasabi and pickled ginger. The rolls are best eaten within 30 minutes of slicing.`;

export const LONG_SUSHI_SENTINELS = [
  'Makes 4 rolls (about 32 pieces), serves 4 to 6',
  '1 pound cooked lump crab meat, picked over for shells and flaked',
  'Roll firmly: lift the near edge of the mat and fold it over the filling',
  'Cut each roll in half crosswise, then cut each half into four equal pieces',
  'Arrange the 32 pieces cut-side up on a chilled platter.',
  'serve immediately with soy sauce, wasabi and pickled ginger',
] as const;

export const LONG_SUSHI_DRAFT: GeneratedRecipeDraft = {
  title: 'California-Style Sushi Rolls',
  description: 'Makes 4 rolls (about 32 pieces); serves 4 to 6.',
  servings: 6,
  prepTime: '35 mins',
  cookTime: '25 mins',
  totalTime: '60 mins',
  cuisine: 'Japanese-American',
  course: 'Main',
  difficulty: 'Medium',
  tags: ['sushi', 'crab', 'california-style'],
  ingredients: [
    { amount: 2, unit: 'cup', name: 'short-grain sushi rice' },
    { amount: 2, unit: 'cup', name: 'cold water' },
    { amount: 3, unit: 'tbsp', name: 'rice vinegar' },
    { amount: 1, unit: 'tbsp', name: 'granulated sugar' },
    { amount: 1, unit: 'tsp', name: 'fine sea salt' },
    { amount: 4, name: 'toasted nori sheets' },
    { amount: 1, unit: 'pound', name: 'cooked lump crab meat', preparation: 'picked over for shells and flaked' },
    { amount: 1, name: 'ripe avocado', preparation: 'pitted, peeled and cut into thin 1 cm strips' },
    { amount: 0.5, name: 'English cucumber', preparation: 'seeded and cut into long thin matchsticks' },
    { amount: 2, unit: 'tbsp', name: 'Japanese-style mayonnaise' },
    { amount: 1, unit: 'tsp', name: 'freshly squeezed lemon juice' },
    { amount: 1, unit: 'tsp', name: 'toasted sesame seeds', optional: true },
  ],
  steps: [
    { text: 'Rinse the rice in a fine-mesh strainer under cool running water, gently rubbing the grains until the water runs mostly clear. Drain thoroughly for 10 minutes so the grains absorb the right amount of water and the rice cooks evenly.' },
    { text: 'Combine the drained rice and 2 cups cold water in a medium heavy-bottomed saucepan. Bring to a boil over medium-high heat, stir once, cover tightly and reduce heat to low. Cook for 15 minutes without lifting the lid, then remove from heat and let steep covered for 10 minutes.', timerMinutes: 15 },
    { text: 'While the rice rests, warm the rice vinegar, sugar and salt in a small saucepan over low heat, stirring just until dissolved. Transfer the rice to a wide shallow bowl, sprinkle with the vinegar mixture and fold gently with a rice paddle until glossy and cooled to body temperature.' },
    { text: 'In a small bowl, whisk the Japanese-style mayonnaise with the lemon juice. Gently fold half of this mixture into the flaked crab meat, keeping the crab in tender pieces; reserve the rest for drizzling over the finished rolls.' },
    { text: 'Place the bamboo mat flat on the counter and lay one nori sheet shiny side down. With damp fingers, spread a quarter of the cooled rice evenly over the nori, leaving a 2 cm border along the far edge and pressing gently so the layer holds together.' },
    { text: 'Arrange a quarter of the crab, avocado and cucumber in a neat line across the lower third of the rice, parallel to the near edge. Do not overfill the roll or the filling will push out when sliced.' },
    { text: 'Roll firmly: lift the near edge of the mat and fold it over the filling, tuck the edge gently into the rice, then continue rolling forward with steady even pressure until the seam is sealed. Repeat with the remaining nori, rice and fillings to make four rolls.' },
    { text: "To slice, dip the sharp chef's knife in the vinegar water and wipe it dry between cuts. Cut each roll in half crosswise, then cut each half into four equal pieces with a single clean sawing motion rather than pressing down. Arrange the 32 pieces cut-side up on a chilled platter." },
    { text: 'Drizzle the reserved lemon mayonnaise lightly over the rolls, scatter with toasted sesame seeds if using, and serve immediately with soy sauce, wasabi and pickled ginger. The rolls are best eaten within 30 minutes of slicing.' },
  ],
};
