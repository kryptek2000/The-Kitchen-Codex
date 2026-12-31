// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { RecipeCardExportModal } from '../../src/components/RecipeCardExportModal';
import type { ObsidianRecipe } from '../../src/types';

vi.mock('html2canvas', () => ({ default: vi.fn() }));

afterEach(() => cleanup());

function cardRecipe(): ObsidianRecipe {
  return {
    id: 'ui06.md', fileName: 'ui06.md', filePath: 'ui06.md', rawMarkdown: '',
    title: 'Signature Roast Chicken',
    tags: ['food/recipes'], category: 'Main Course', cuisine: 'British',
    prepTime: '20 mins', cookTime: '1 hr', servings: 4,
    image: '/app-images/starter/thai-green-coconut-curry.jpg',
    source: 'Example Kitchen',
    ingredients: [{ original: '1 whole chicken', name: 'chicken' }],
    instructions: [{ stepNumber: 1, text: '**Roast** until golden and *rest* before carving.' }],
    notes: '**Make ahead**: reserve pan juices.',
    nutrition: { calories: 400, protein: 30, carbohydrates: 10, fat: 20 },
    dataviewFields: {
      description: 'A crisp chicken ![photo](Assets/secret.jpg) with **bold** flavor.',
    },
    callouts: [], wikilinks: [],
  } as unknown as ObsidianRecipe;
}

describe('UI-06 Signature Edition recipe card', () => {
  it('removes raw image refs and renders safe Markdown in description, notes and instructions', () => {
    const { container } = render(
      <RecipeCardExportModal recipe={cardRecipe()} currentServings={4} onClose={vi.fn()} />,
    );
    const text = container.textContent ?? '';
    expect(text).not.toContain('![photo]');
    expect(text).not.toContain('Assets/secret.jpg');
    expect(text).toContain('A crisp chicken');
    expect(container.querySelectorAll('strong').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll('em').length).toBeGreaterThanOrEqual(1);
  });

  it('removes fabricated serving advice and labels nutrition serving basis + branded footer', () => {
    const { container } = render(
      <RecipeCardExportModal recipe={cardRecipe()} currentServings={4} onClose={vi.fn()} />,
    );
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/Allow to cool before slicing|Serve warm and enjoy immediately|Enjoy prepared fresh to taste|Summer Salad/);
    expect(text).toContain('Total nutrition · 4 servings');
    expect(text).toContain('kitchencodex.app');
    expect(text).toContain('Chef\'s Notes');
    expect(text).toContain('Example Kitchen');
    const photo = screen.getByRole('img', { name: 'Signature Roast Chicken' });
    expect(photo.getAttribute('style')).toContain('/app-images/starter/thai-green-coconut-curry.jpg');
    expect(photo.style.backgroundSize).toBe('cover');
    for (const theme of ['classic', 'modern', 'obsidian', 'kraft']) {
      expect(screen.getByRole('button', { name: theme })).toBeTruthy();
    }
  });

  it('omits the photograph section entirely when no genuine recipe photograph exists', () => {
    const noPhoto = { ...cardRecipe(), image: undefined, rawMarkdown: '' } as ObsidianRecipe;
    render(
      <RecipeCardExportModal recipe={noPhoto} currentServings={4} onClose={vi.fn()} />,
    );
    expect(screen.queryByRole('img')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });

  it('preserves Chef\'s Notes paragraphs, bullet lists, line breaks and emphasis', () => {
    const notesRecipe = {
      ...cardRecipe(),
      notes: '**Make ahead**: reserve sauce.\n\n- First note line\n- Second note line\n\nLine one\nLine two',
    } as ObsidianRecipe;
    render(
      <RecipeCardExportModal recipe={notesRecipe} currentServings={4} onClose={vi.fn()} />,
    );
    const notesHeading = screen.getByText("Chef's Notes");
    const notesBox = notesHeading.parentElement!;
    expect(notesBox.querySelectorAll('ul li')).toHaveLength(2);
    expect(notesBox.querySelectorAll('p').length).toBeGreaterThanOrEqual(2);
    expect(notesBox.querySelectorAll('br').length).toBeGreaterThanOrEqual(1);
    expect(notesBox.querySelector('strong')?.textContent).toBe('Make ahead');
  });

  it('keeps consistent title-to-metrics spacing wrapper and centers step numbers', () => {
    const { container } = render(
      <RecipeCardExportModal recipe={cardRecipe()} currentServings={4} onClose={vi.fn()} />,
    );
    const title = container.querySelector('h1')!;
    const titleBlock = title.parentElement!;
    expect(titleBlock.className).toContain('recipe-card-title-block');
    const spacer = titleBlock.nextElementSibling as HTMLElement;
    expect(spacer.className).toContain('recipe-card-title-spacer');
    expect(spacer.style.height).toBe('16px');
    const stepMarker = container.querySelector('ol li > span')! as HTMLElement;
    expect(stepMarker.className).toContain('recipe-step-marker');
    expect(stepMarker.getAttribute('data-step-label')).toBe('1');
    expect(stepMarker.className).toContain('rounded-full');
    expect(stepMarker.className).toContain('tabular-nums');
    expect(stepMarker.style.width).toBe('22px');
    expect(stepMarker.style.height).toBe('22px');
    expect(stepMarker.style.lineHeight).toBe('22px');
    expect(stepMarker.style.textAlign).toBe('center');
  });

  it('updates the total nutrition serving basis when servings change', () => {
    render(
      <RecipeCardExportModal recipe={cardRecipe()} currentServings={4} onClose={vi.fn()} />,
    );
    expect(screen.getByText('Total nutrition · 4 servings')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    expect(screen.getByText('Total nutrition · 5 servings')).toBeTruthy();
  });
});
