import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import '@/shared/lib/i18n-v070-theme';
import { cn } from '@/shared/lib/cn';
import { triggerHaptic } from '@/shared/lib/telegram';
import { THEME_MODES, type ThemeMode } from '@/shared/lib/theme-mode';
import { Check, Contrast, Moon, Sun } from '@/shared/ui/icons';

const OPTION_ICONS = { light: Sun, dark: Moon, contrast: Contrast } as const;

export interface ThemeModeMenuProps {
  id: string;
  current: ThemeMode;
  onSelect: (mode: ThemeMode) => void;
  onClose: () => void;
}

/**
 * ADR-0020 §2 — the three-mode picker panel: Light / Dark / High contrast.
 *
 * A `radiogroup` of three native buttons (`role="radio"`, `aria-checked`, roving
 * `tabIndex`), so a screen reader announces "Theme, radio group, 1 of 3" and the
 * arrow keys walk the options like any other radio group. Enter/Space activate a
 * radio natively; Escape and Tab are handled by the trigger that owns `open`
 * (`ToolbarControls`), which also restores focus to the trigger on close.
 *
 * This module is loaded as its own chunk (see `toolbar-controls.tsx`) and imports
 * the v070 copy bundle for its side effect, so neither the four labels nor the
 * panel's markup touch the entry chunk.
 */
export default function ThemeModeMenu({ id, current, onSelect, onClose }: ThemeModeMenuProps) {
  const { t } = useTranslation();
  const [active, setActive] = useState(() => Math.max(0, THEME_MODES.indexOf(current)));
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  // Opening the panel moves focus into it: the trigger is only a disclosure, and a
  // keyboard user needs to land on an option, not on the wrapper.
  useEffect(() => {
    buttons.current[active]?.focus();
  }, [active]);

  const focusOption = (index: number) => {
    setActive(index);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      focusOption((active + 1) % THEME_MODES.length);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      focusOption((active - 1 + THEME_MODES.length) % THEME_MODES.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusOption(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusOption(THEME_MODES.length - 1);
    } else if (event.key === 'Tab') {
      // Let the browser move focus on, but close the panel so it cannot be left
      // floating over the page.
      onClose();
    }
  };

  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={t('theme.mode.group')}
      onKeyDown={handleKeyDown}
      className="absolute end-0 top-full z-50 mt-2 w-44 rounded-card border border-border bg-popover p-1 text-foreground shadow-lg"
    >
      {THEME_MODES.map((mode, index) => {
        const Icon = OPTION_ICONS[mode];
        const selected = mode === current;
        return (
          <button
            key={mode}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === active ? 0 : -1}
            onClick={() => {
              triggerHaptic('selection');
              onSelect(mode);
              onClose();
            }}
            className={cn(
              'flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-control px-2 text-start text-body transition-colors',
              selected ? 'bg-muted font-semibold' : 'hover:bg-muted',
            )}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{t(`theme.mode.${mode}`)}</span>
            {selected ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </div>
  );
}
