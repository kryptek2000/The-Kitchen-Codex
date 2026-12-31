import React, { useState, useRef, useEffect } from 'react';
import { 
  X, Download, Printer, Copy, Check, Sparkles, 
  Clock, Users, Flame, ChefHat, FileText, Utensils 
} from 'lucide-react';
import { ObsidianRecipe } from '../types';
import { scaleIngredientText } from '../utils/markdownParser';
import { nutritionForServings, roundNutritionForDisplay, resolveNutritionBase } from '../utils/nutrition';
import { downloadMarkdownFile } from '../utils/vaultFileSystem';
import { getRecipeImage, DEFAULT_FOOD_IMAGES, LOCAL_RECIPE_IMAGE_PLACEHOLDER } from '../utils/imageHelper';
import { useVaultImage } from '../hooks/useVaultImage';
import { useVaultAssetScope } from '../hooks/VaultAssetScopeContext';
import { normalizeCardColors } from '../utils/cardExportColors';
import html2canvas from 'html2canvas';

interface RecipeCardExportModalProps {
  recipe: ObsidianRecipe;
  currentServings: number;
  onClose: () => void;
}

type CardTheme = 'classic' | 'modern' | 'obsidian' | 'kraft';

/**
 * Zero-fabrication: show a recipe's prep/cook time verbatim, or a neutral em
 * dash when the recipe has no such value. Never invent a placeholder duration.
 */
export function cardTiming(value?: string): string {
  return value && value.trim() ? value : '—';
}

export function RecipeCardExportModal({ recipe, currentServings: initialServings, onClose }: RecipeCardExportModalProps) {
  const [servings, setServings] = useState<number>(initialServings || recipe.servings || 4);
  const [theme, setTheme] = useState<CardTheme>('classic');
  const [includeNutrition, setIncludeNutrition] = useState<boolean>(true);
  const [includeNotes, setIncludeNotes] = useState<boolean>(true);
  const [includeImage, setIncludeImage] = useState<boolean>(true);
  const [imageError, setImageError] = useState<boolean>(false);
  const [isExportingImage, setIsExportingImage] = useState<boolean>(false);
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);

  const cardRef = useRef<HTMLDivElement>(null);

  const baseServings = recipe.servings || 4;
  // Nutrition displayed on the card is scaled deterministically to the selected
  // servings, matching the recipe-total / baseServings × requested contract.
  const cardNutrition = roundNutritionForDisplay(
    nutritionForServings(recipe.nutrition, resolveNutritionBase(recipe.nutrition), servings)
  );
  const assetScope = useVaultAssetScope();
  const defaultImg = getRecipeImage(recipe, assetScope);
  const reactiveVaultImage = useVaultImage(recipe.image, defaultImg);
  const imageUrl = imageError ? DEFAULT_FOOD_IMAGES.default : (reactiveVaultImage || defaultImg);
  const hasGenuineCardPhoto =
    !imageError
    && Boolean(imageUrl)
    && imageUrl !== DEFAULT_FOOD_IMAGES.default
    && imageUrl !== LOCAL_RECIPE_IMAGE_PLACEHOLDER;

  useEffect(() => {
    setImageError(false);
    if (!imageUrl || imageUrl === DEFAULT_FOOD_IMAGES.default || imageUrl === LOCAL_RECIPE_IMAGE_PLACEHOLDER) return;
    const probe = new Image();
    probe.onerror = () => setImageError(true);
    probe.src = imageUrl;
    return () => {
      probe.onerror = null;
    };
  }, [imageUrl]);

  // Independent description mapping (never fallback to Chef's Notes)
  const recipeDescription = recipe.dataviewFields?.description || recipe.dataviewFields?.summary || (recipe as any).description || (recipe as any).summary || '';

  // Food Display detection (Strictly actual dataview fields, no fabrication)
  const foodDisplayText = recipe.dataviewFields?.foodDisplay || recipe.dataviewFields?.presentation;
  const hasFoodDisplay = Boolean(foodDisplayText);

  const categoryLabel = recipe.category || recipe.cuisine || 'Recipe';

  // Never expose raw Markdown image references or Vault asset paths in card prose.
  const stripMarkdownImages = (value: string): string => String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/(?:^|\s)(?:Assets\/|app-images\/)[^\s]+/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const cardDescription = stripMarkdownImages(recipeDescription);
  const cardNotes = stripMarkdownImages(recipe.notes || '');
  const cardFoodDisplay = stripMarkdownImages(foodDisplayText || '');

  // Helper to render markdown formatting in instruction text (bold, italic, code)
  const renderMarkdownText = (text: string) => {
    if (!text) return null;
    const parts: React.ReactNode[] = [];
    const regex = /(\*\*.*?\*\*|\*.*?\*|__.*?__|_[^_]+_|`.*?`)/g;
    const tokens = text.split(regex);

    tokens.forEach((token, index) => {
      if (!token) return;
      if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
        parts.push(<strong key={index} className="font-bold">{token.slice(2, -2)}</strong>);
      } else if ((token.startsWith('*') && token.endsWith('*')) || (token.startsWith('_') && token.endsWith('_'))) {
        parts.push(<em key={index} className="italic">{token.slice(1, -1)}</em>);
      } else if (token.startsWith('`') && token.endsWith('`')) {
        parts.push(<code key={index} className="font-mono bg-black/10 px-1 rounded">{token.slice(1, -1)}</code>);
      } else {
        parts.push(<span key={index}>{token}</span>);
      }
    });

    return <>{parts}</>;
  };

  // Safe block-level Markdown renderer for Chef's Notes: paragraphs, bullet and
  // numbered lists, deliberate line breaks and inline emphasis. Never injects HTML.
  const renderMarkdownBlocks = (text: string) => {
    if (!text) return null;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const blocks: React.ReactNode[] = [];
    let index = 0;
    let key = 0;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (!line.trim()) { index += 1; continue; }
      const bulletMatch = /^\s*[-*+•]\s+(.*)$/.exec(line);
      const numberMatch = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (bulletMatch || numberMatch) {
        const ordered = Boolean(numberMatch);
        const items: React.ReactNode[] = [];
        while (index < lines.length) {
          const current = lines[index] ?? '';
          const match = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(current) : /^\s*[-*+•]\s+(.*)$/.exec(current);
          if (!match) break;
          items.push(<li key={items.length}>{renderMarkdownText(match[1] ?? '')}</li>);
          index += 1;
        }
        blocks.push(ordered ? (
          <ol key={key++} className="list-decimal space-y-1 pl-4 marker:opacity-70">{items}</ol>
        ) : (
          <ul key={key++} className="list-disc space-y-1 pl-4 marker:opacity-70">{items}</ul>
        ));
        continue;
      }
      const paragraphLines: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (!current.trim()) { index += 1; break; }
        if (/^\s*[-*+•]\s+/.test(current) || /^\s*\d+[.)]\s+/.test(current)) break;
        paragraphLines.push(current);
        index += 1;
      }
      const paragraph: React.ReactNode[] = [];
      paragraphLines.forEach((paragraphLine, lineIndex) => {
        if (lineIndex > 0) paragraph.push(<br key={`br-${lineIndex}`} />);
        paragraph.push(<React.Fragment key={`line-${lineIndex}`}>{renderMarkdownText(paragraphLine)}</React.Fragment>);
      });
      blocks.push(<p key={key++}>{paragraph}</p>);
    }
    return <>{blocks}</>;
  };

  const handleDownloadImage = async () => {
    if (!cardRef.current) return;
    try {
      setIsExportingImage(true);
      const canvas = await html2canvas(cardRef.current, {
        scale: 3.5,
        useCORS: true,
        allowTaint: true,
        backgroundColor: null,
        logging: false,
        onclone: (clonedDoc) => {
          const clonedWin = clonedDoc.defaultView;
          // html2canvas 1.4.1 positions glyphs lower within line boxes than the
          // browser (font-metric difference). Compensate the title-to-metrics
          // gap in the export clone so the PNG matches the corrected preview.
          const titleSpacer = clonedDoc.querySelector('.recipe-card-title-spacer') as HTMLElement | null;
          if (titleSpacer) {
            const hasDescription = Boolean(clonedDoc.querySelector('.recipe-card-title-block p'));
            titleSpacer.style.height = hasDescription ? '25px' : '37px';
          }
          // html2canvas does not honor flex/line-height vertical centering for
          // text. Render each numbered step marker as a high-resolution canvas
          // image with optically centered numerals for exact PNG fidelity.
          if (clonedWin) {
            const markers = Array.from(clonedDoc.querySelectorAll<HTMLElement>('.recipe-step-marker[data-step-label]'));
            for (const marker of markers) {
              const label = marker.getAttribute('data-step-label') || marker.textContent?.trim() || '';
              if (!label) continue;
              const cs = clonedWin.getComputedStyle(marker);
              const rect = marker.getBoundingClientRect();
              const size = Math.round(rect.width || 22);
              const pixelScale = 4;
              const canvas = clonedDoc.createElement('canvas');
              canvas.width = size * pixelScale;
              canvas.height = size * pixelScale;
              const ctx = canvas.getContext('2d');
              if (!ctx) continue;
              const center = (size * pixelScale) / 2;
              const borderWidthCss = parseFloat(cs.borderTopWidth) || 1.5;
              const borderWidthPx = Math.max(1, borderWidthCss * pixelScale);
              const radius = Math.max(1, center - borderWidthPx / 2);
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              ctx.beginPath();
              ctx.arc(center, center, radius, 0, Math.PI * 2);
              ctx.fillStyle = cs.backgroundColor;
              ctx.fill();
              ctx.lineWidth = borderWidthPx;
              ctx.strokeStyle = cs.borderTopColor;
              ctx.stroke();
              const fontWeight = cs.fontWeight || '700';
              const fontFamily = cs.fontFamily || 'Georgia, serif';
              let fontSize = (parseFloat(cs.fontSize) || 11) * pixelScale;
              const maxTextWidth = (size - borderWidthCss * 2 - 4) * pixelScale;
              ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
              let metrics = ctx.measureText(label);
              if (metrics.width > maxTextWidth && metrics.width > 0) {
                fontSize = fontSize * (maxTextWidth / metrics.width);
                ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
                metrics = ctx.measureText(label);
              }
              const ascent = metrics.actualBoundingBoxAscent ?? fontSize * 0.72;
              const descent = metrics.actualBoundingBoxDescent ?? fontSize * 0.2;
              const baseline = center + (ascent - descent) / 2;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'alphabetic';
              ctx.fillStyle = cs.color;
              ctx.fillText(label, center, baseline);
              const img = clonedDoc.createElement('img');
              img.src = canvas.toDataURL('image/png');
              img.width = size;
              img.height = size;
              img.style.width = `${size}px`;
              img.style.height = `${size}px`;
              img.style.display = 'block';
              img.style.flexShrink = '0';
              img.setAttribute('aria-hidden', 'true');
              marker.replaceWith(img);
            }
          }
          // Keep stylesheets intact so the Tailwind v4 layout & typography are
          // preserved. html2canvas 1.4.1 cannot parse the modern colour
          // functions (oklch/oklab/color-mix) Tailwind v4 emits, so resolve
          // only those to sRGB inline styles before capture.
          normalizeCardColors(clonedDoc);
        },
      });
      const image = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = image;
      a.download = `${recipe.title.toLowerCase().replace(/[^a-z0-9]/g, '_')}_recipe_card.png`;
      a.click();
    } catch (err) {
      console.error('Failed to generate recipe card image:', err);
    } finally {
      setIsExportingImage(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleCopyText = () => {
    const textLines = [
      recipe.title,
      recipe.source ? `Source: ${recipe.source}` : '',
      `Cuisine: ${recipe.cuisine || 'General'} | Category: ${recipe.category || 'Recipe'} | Servings: ${servings}`,
      recipe.prepTime ? `Prep: ${recipe.prepTime} | Cook: ${recipe.cookTime || 'N/A'}` : '',
      '',
      '### Ingredients',
      ...(recipe.ingredients || []).map(ing => `- ${ing.original || (ing.name ? `${ing.amount || ''} ${ing.unit || ''} ${ing.name}` : '')}`),
      '',
      '### Instructions',
      ...(recipe.instructions || []).map((step, idx) => `${idx + 1}. ${step.text}`),
      recipe.notes && includeNotes ? `\n### Notes\n${recipe.notes}` : ''
    ].filter(Boolean).join('\n');

    navigator.clipboard.writeText(textLines);
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 2000);
  };

  const handleCopyHtml = () => {
    if (!cardRef.current) return;
    const htmlContent = cardRef.current.innerHTML;
    const blob = new Blob([htmlContent], { type: 'text/html' });
    const clipboardItem = new ClipboardItem({ 'text/html': blob, 'text/plain': new Blob([cardRef.current.innerText], { type: 'text/plain' }) });
    navigator.clipboard.write([clipboardItem]).then(() => {
      setCopiedHtml(true);
      setTimeout(() => setCopiedHtml(false), 2000);
    }).catch(() => {
      navigator.clipboard.writeText(cardRef.current?.innerHTML || '');
      setCopiedHtml(true);
      setTimeout(() => setCopiedHtml(false), 2000);
    });
  };

  const themeConfigs = {
    classic: {
      bg: '#FFFDF9',
      color: '#2C2621',
      border: '#E6DEC9',
      accent: '#92400E',
      badgeBg: 'rgba(217, 119, 6, 0.1)',
      badgeBorder: 'rgba(217, 119, 6, 0.25)',
      boxBg: 'rgba(0, 0, 0, 0.03)',
      boxBorder: 'rgba(0, 0, 0, 0.08)',
      stepBg: 'rgba(217, 119, 6, 0.15)',
      bullet: '#D97706'
    },
    modern: {
      bg: '#FFFFFF',
      color: '#0F172A',
      border: '#E2E8F0',
      accent: '#4F46E5',
      badgeBg: 'rgba(79, 70, 229, 0.08)',
      badgeBorder: 'rgba(79, 70, 229, 0.25)',
      boxBg: 'rgba(0, 0, 0, 0.02)',
      boxBorder: 'rgba(0, 0, 0, 0.06)',
      stepBg: 'rgba(79, 70, 229, 0.12)',
      bullet: '#4F46E5'
    },
    obsidian: {
      bg: '#18181B',
      color: '#F4F4F5',
      border: 'rgba(255, 255, 255, 0.15)',
      accent: '#FBBF24',
      badgeBg: 'rgba(251, 191, 36, 0.12)',
      badgeBorder: 'rgba(251, 191, 36, 0.3)',
      boxBg: 'rgba(255, 255, 255, 0.04)',
      boxBorder: 'rgba(255, 255, 255, 0.08)',
      stepBg: 'rgba(251, 191, 36, 0.2)',
      bullet: '#FBBF24'
    },
    kraft: {
      bg: '#F4ECE1',
      color: '#3D3226',
      border: '#D9C8B2',
      accent: '#78350F',
      badgeBg: 'rgba(120, 53, 15, 0.1)',
      badgeBorder: 'rgba(120, 53, 15, 0.25)',
      boxBg: 'rgba(0, 0, 0, 0.03)',
      boxBorder: 'rgba(0, 0, 0, 0.08)',
      stepBg: 'rgba(120, 53, 15, 0.15)',
      bullet: '#92400E'
    }
  };

  const currentThemeConfig = themeConfigs[theme];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-6 overflow-y-auto">
      <style>{`
        @media print {
          html,
          body,
          #root,
          .fixed,
          .recipe-card-modal-shell,
          .overflow-y-auto,
          .recipe-card-print-container {
            background: white !important;
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }
          body {
            color: black !important;
          }
          body * {
            visibility: hidden !important;
          }
          .recipe-card-print-container,
          .recipe-card-print-container * {
            visibility: visible !important;
          }
          .recipe-card-print-container {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            box-shadow: none !important;
            border: none !important;
            width: 100% !important;
            max-width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          .fixed {
            position: static !important;
            display: block !important;
            padding: 0 !important;
            overflow: visible !important;
            background: white !important;
          }
          .modal-header,
          .modal-controls-bar,
          .modal-footer,
          header,
          nav,
          button {
            display: none !important;
          }
          .overflow-y-auto {
            display: block !important;
            overflow: visible !important;
            max-height: none !important;
            padding: 0 !important;
          }
          .recipe-card-modal-shell {
            display: block !important;
            max-height: none !important;
            overflow: visible !important;
            border: none !important;
            box-shadow: none !important;
            background: white !important;
          }
          .recipe-card-sheet {
            border-radius: 0 !important;
          }
          .recipe-card-header {
            padding: 14px 28px 12px !important;
          }
          .recipe-card-title-block {
            margin-bottom: 10px !important;
          }
          .recipe-card-photo {
            height: 170px !important;
          }
          .recipe-card-body {
            padding: 14px 28px 16px !important;
          }
          .recipe-card-footer {
            margin-top: 14px !important;
            padding-top: 10px !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          li, h3, h4, .break-inside-avoid {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
      <div className="recipe-card-modal-shell relative w-full max-w-4xl bg-[#121214] border border-white/15 rounded-3xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        
        {/* Modal Header */}
        <div className="modal-header flex items-center justify-between px-6 py-4 border-b border-white/10 bg-[#18181B]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-serif font-bold text-white">Recipe Card & Export Studio</h2>
              <p className="text-xs text-gray-400">Design a stunning printable card matching culinary publications</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-white rounded-full hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Studio Controls Bar */}
        <div className="modal-controls-bar flex flex-wrap items-center justify-between gap-4 px-6 py-3 bg-[#1A1A1E] border-b border-white/10 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {/* Theme Selector */}
            <div className="flex items-center gap-1.5 bg-black/30 p-1 rounded-xl border border-white/10">
              <span className="text-gray-400 font-medium px-2">Theme:</span>
              {(['classic', 'modern', 'obsidian', 'kraft'] as CardTheme[]).map((t) => (
                <button
                  key={t}
                  onClick={() => setTheme(t)}
                  className={`px-2.5 py-1 rounded-lg font-medium capitalize transition-all ${
                    theme === t 
                      ? 'bg-amber-500 text-black shadow-sm font-bold' 
                      : 'text-gray-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {/* Servings Adjuster */}
            <div className="flex items-center gap-2 bg-black/30 px-3 py-1 rounded-xl border border-white/10 text-gray-300">
              <Users className="w-3.5 h-3.5 text-amber-400" />
              <span>Servings:</span>
              <button 
                onClick={() => setServings(Math.max(1, servings - 1))}
                className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold flex items-center justify-center"
              >
                -
              </button>
              <span className="font-bold text-white w-4 text-center">{servings}</span>
              <button 
                onClick={() => setServings(servings + 1)}
                className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold flex items-center justify-center"
              >
                +
              </button>
            </div>
          </div>

          {/* Quick Toggles */}
          <div className="flex items-center gap-3 text-gray-300">
            <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
              <input 
                type="checkbox" 
                checked={includeImage} 
                onChange={(e) => setIncludeImage(e.target.checked)}
                className="rounded bg-black/40 border-white/20 text-amber-500 focus:ring-0"
              />
              <span>Photo</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
              <input 
                type="checkbox" 
                checked={includeNutrition} 
                onChange={(e) => setIncludeNutrition(e.target.checked)}
                className="rounded bg-black/40 border-white/20 text-amber-500 focus:ring-0"
              />
              <span>Nutrition</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
              <input 
                type="checkbox" 
                checked={includeNotes} 
                onChange={(e) => setIncludeNotes(e.target.checked)}
                className="rounded bg-black/40 border-white/20 text-amber-500 focus:ring-0"
              />
              <span>Notes</span>
            </label>
          </div>
        </div>

        {/* Scrollable Preview Area */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-8 bg-[#0B0B0E] flex items-start justify-center">
          <div className="w-full max-w-3xl recipe-card-print-container">
            <div
              ref={cardRef}
              style={{
                backgroundColor: currentThemeConfig.bg,
                color: currentThemeConfig.color,
                borderColor: currentThemeConfig.border,
              }}
              className="recipe-card-sheet overflow-hidden rounded-2xl border-[1.5px] shadow-2xl transition-all duration-300 break-inside-auto"
            >
              {/* Brand header */}
              <div className="flex items-center justify-between gap-3 px-8 pt-6">
                <div className="flex items-center gap-2">
                  <ChefHat className="h-4 w-4" style={{ color: currentThemeConfig.accent }} />
                  <span className="font-serif text-[11px] font-bold uppercase tracking-[0.22em]" style={{ color: currentThemeConfig.accent }}>
                    The Kitchen Codex
                  </span>
                </div>
                <span className="text-[10px] font-serif font-bold uppercase tracking-[0.16em] opacity-70">
                  {recipe.cuisine || 'Global'} • {recipe.category || 'Recipe'}
                </span>
              </div>

              {/* Full-width title, description and compact metrics */}
              <div className="recipe-card-header px-8 pb-6 pt-5">
                <div className="recipe-card-title-block">
                  <h1
                    className="break-words font-serif text-3xl font-bold tracking-tight sm:text-4xl md:text-[2.75rem]"
                    style={{ lineHeight: '1.15', marginBottom: cardDescription ? '8px' : 0 }}
                  >
                    {recipe.title}
                  </h1>

                  {cardDescription && (
                    <p
                      className="max-w-[72ch] break-words text-xs opacity-85 sm:text-sm"
                      style={{ lineHeight: '1.5', marginTop: 0, marginBottom: 0 }}
                    >
                      {renderMarkdownText(cardDescription)}
                    </p>
                  )}
                </div>
                <div aria-hidden="true" className="recipe-card-title-spacer" style={{ height: '16px' }} />

                <div
                  style={{ backgroundColor: currentThemeConfig.boxBg, borderColor: currentThemeConfig.boxBorder }}
                  className="grid grid-cols-3 gap-2 rounded-xl border p-2.5 text-center"
                >
                  <div className="flex flex-col items-center justify-center">
                    <Clock className="mb-0.5 h-3.5 w-3.5 opacity-75" style={{ color: currentThemeConfig.accent }} />
                    <span className="text-[9px] font-bold uppercase tracking-wider opacity-60">Prep</span>
                    <span className="mt-0.5 font-serif text-xs font-bold sm:text-sm">{cardTiming(recipe.prepTime)}</span>
                  </div>
                  <div className="flex flex-col items-center justify-center border-x" style={{ borderColor: currentThemeConfig.boxBorder }}>
                    <Flame className="mb-0.5 h-3.5 w-3.5 opacity-75" style={{ color: currentThemeConfig.accent }} />
                    <span className="text-[9px] font-bold uppercase tracking-wider opacity-60">Cook</span>
                    <span className="mt-0.5 font-serif text-xs font-bold sm:text-sm">{cardTiming(recipe.cookTime)}</span>
                  </div>
                  <div className="flex flex-col items-center justify-center">
                    <Users className="mb-0.5 h-3.5 w-3.5 opacity-75" style={{ color: currentThemeConfig.accent }} />
                    <span className="text-[9px] font-bold uppercase tracking-wider opacity-60">Servings</span>
                    <span className="mt-0.5 font-serif text-xs font-bold sm:text-sm">{servings}</span>
                  </div>
                </div>
              </div>

              {/* Prominent edge-to-edge photography — background cover preserves
                  aspect ratio and crop in both live preview and html2canvas PNG export. */}
              {includeImage && hasGenuineCardPhoto && (
                <div
                  role="img"
                  aria-label={recipe.title}
                  className="recipe-card-photo h-56 w-full bg-cover bg-center sm:h-72"
                  style={{
                    backgroundImage: `url(${JSON.stringify(imageUrl)})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                    backgroundRepeat: 'no-repeat',
                  }}
                />
              )}

              <div className="recipe-card-body px-8 pb-8 pt-5">
                {/* Nutrition bar with explicit serving basis */}
                {includeNutrition && recipe.nutrition && (
                  <div
                    style={{ backgroundColor: currentThemeConfig.boxBg, borderColor: currentThemeConfig.boxBorder }}
                    className="mb-5 rounded-xl border p-3 break-inside-avoid"
                  >
                    <div className="mb-2 text-center text-[10px] font-medium uppercase tracking-[0.14em] opacity-65">
                      Total nutrition · {servings} {servings === 1 ? 'serving' : 'servings'}
                    </div>
                    <div className="flex items-center justify-around text-xs font-medium">
                      <div className="text-center">
                        <span className="block text-[10px] uppercase opacity-70">Calories</span>
                        <span className="font-bold">{cardNutrition.calories ?? recipe.calories ?? '—'} kcal</span>
                      </div>
                      <div className="h-6 w-px bg-current opacity-20" />
                      <div className="text-center">
                        <span className="block text-[10px] uppercase opacity-70">Protein</span>
                        <span className="font-bold">{cardNutrition.protein ? `${cardNutrition.protein}g` : '—'}</span>
                      </div>
                      <div className="h-6 w-px bg-current opacity-20" />
                      <div className="text-center">
                        <span className="block text-[10px] uppercase opacity-70">Carbs</span>
                        <span className="font-bold">{cardNutrition.carbohydrates ? `${cardNutrition.carbohydrates}g` : '—'}</span>
                      </div>
                      <div className="h-6 w-px bg-current opacity-20" />
                      <div className="text-center">
                        <span className="block text-[10px] uppercase opacity-70">Fat</span>
                        <span className="font-bold">{cardNutrition.fat ? `${cardNutrition.fat}g` : '—'}</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Ingredients & Instructions */}
                <div className="grid grid-cols-1 gap-8 md:grid-cols-12">
                  <div className="space-y-5 md:col-span-5">
                    <div className="break-inside-avoid">
                      <div style={{ borderColor: currentThemeConfig.border }} className="mb-3 flex items-center justify-between border-b pb-2">
                        <h3 className="flex items-center gap-2 font-serif text-sm font-bold uppercase tracking-wider">
                          <ChefHat className="h-4 w-4" style={{ color: currentThemeConfig.accent }} />
                          Ingredients
                        </h3>
                      </div>
                      <ul className="space-y-2 text-xs leading-relaxed">
                        {(recipe.ingredients || []).map((ing, idx) => {
                          const scaledText = scaleIngredientText(ing.original, baseServings, servings);
                          return (
                            <li key={idx} className="flex items-start gap-2 break-inside-avoid">
                              <span
                                style={{ backgroundColor: currentThemeConfig.bullet }}
                                className="mt-1.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                              />
                              <span className="break-words opacity-95">{scaledText}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>

                    {includeNotes && cardNotes && (
                      <div
                        style={{ backgroundColor: currentThemeConfig.boxBg, borderColor: currentThemeConfig.boxBorder }}
                        className="space-y-2 rounded-xl border p-4 text-xs break-inside-avoid"
                      >
                        <h4 className="font-serif text-[11px] font-bold uppercase tracking-wider" style={{ color: currentThemeConfig.accent }}>
                          Chef's Notes
                        </h4>
                        <div className="space-y-2 break-words text-xs leading-relaxed opacity-85">
                          {renderMarkdownBlocks(cardNotes)}
                        </div>
                      </div>
                    )}

                    {hasFoodDisplay && cardFoodDisplay && (
                      <div
                        style={{ backgroundColor: currentThemeConfig.boxBg, borderColor: currentThemeConfig.boxBorder }}
                        className="space-y-1 rounded-xl border p-4 break-inside-avoid"
                      >
                        <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: currentThemeConfig.accent }}>
                          Food Display
                        </div>
                        <p className="break-words text-[11px] leading-relaxed opacity-80">
                          {renderMarkdownText(cardFoodDisplay)}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="space-y-4 md:col-span-7">
                    <div style={{ borderColor: currentThemeConfig.border }} className="mb-3 border-b pb-2 break-inside-avoid">
                      <h3 className="font-serif text-sm font-bold uppercase tracking-wider">Instructions</h3>
                    </div>
                    <ol className="space-y-4 text-xs leading-relaxed">
                      {(recipe.instructions || []).map((step, idx) => {
                        const label = String(idx + 1);
                        return (
                          <li key={idx} className="flex items-start gap-3 break-inside-avoid">
                            <span
                              style={{
                                backgroundColor: currentThemeConfig.stepBg,
                                color: currentThemeConfig.accent,
                                borderColor: currentThemeConfig.border,
                                width: '22px',
                                height: '22px',
                                lineHeight: '22px',
                                textAlign: 'center',
                                fontSize: label.length > 1 ? '9.5px' : '11px',
                                padding: 0,
                                boxSizing: 'border-box',
                              }}
                              className="recipe-step-marker inline-block shrink-0 rounded-full border font-serif font-bold tabular-nums shadow-sm"
                              data-step-label={label}
                            >
                              {label}
                            </span>
                            <div className="break-words pt-0.5 opacity-95">{renderMarkdownText(step.text)}</div>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                </div>

                {/* Discreet branded footer */}
                <div style={{ borderColor: currentThemeConfig.border }} className="recipe-card-footer mt-8 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-[10px] opacity-70">
                  <span className="break-words">{recipe.source ? `Source: ${recipe.source}` : 'The Kitchen Codex'}</span>
                  <span className="font-serif font-bold tracking-[0.14em]">kitchencodex.app</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Modal Footer Actions */}
        <div className="modal-footer px-6 py-4 bg-[#18181B] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-gray-400 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span>Ready for printing, blogging, or Obsidian vault sharing</span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Copy Text */}
            <button
              onClick={handleCopyText}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 text-xs font-medium transition-colors"
            >
              {copiedText ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              <span>{copiedText ? 'Copied Text!' : 'Copy Text'}</span>
            </button>

            {/* Copy HTML */}
            <button
              onClick={handleCopyHtml}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 text-xs font-medium transition-colors"
            >
              {copiedHtml ? <Check className="w-4 h-4 text-emerald-400" /> : <FileText className="w-4 h-4" />}
              <span>{copiedHtml ? 'Copied Rich Card!' : 'Copy Rich Card'}</span>
            </button>

            {/* Print */}
            <button
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 text-xs font-medium transition-colors"
            >
              <Printer className="w-4 h-4 text-amber-400" />
              <span>Print</span>
            </button>

            {/* Download Markdown */}
            <button
              onClick={() => downloadMarkdownFile(recipe.fileName, recipe.rawMarkdown)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-200 border border-white/10 text-xs font-medium transition-colors"
            >
              <Download className="w-4 h-4" />
              <span>Download .md</span>
            </button>

            {/* Download PNG Image */}
            <button
              onClick={handleDownloadImage}
              disabled={isExportingImage}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold shadow-md transition-colors disabled:opacity-50"
            >
              <Download className="w-4 h-4 fill-current" />
              <span>{isExportingImage ? 'Rendering PNG...' : 'Download Image (PNG)'}</span>
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}

