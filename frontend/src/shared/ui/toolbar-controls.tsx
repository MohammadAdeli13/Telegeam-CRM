import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeLanguage, setAppLanguage } from '@/shared/lib/i18n';
import { useTheme } from '@/shared/lib/theme-context';
import type { ThemeMode } from '@/shared/lib/theme-mode';
import { Contrast, Languages, Moon, Sun } from '@/shared/ui/icons';
import { Button } from './button';

/**
 * ADR-0020 §2 — the picker panel travels in its own chunk together with the v070
 * copy bundle, so neither the four labels nor the panel markup can land in the
 * entry chunk (a hard 130,000 B ceiling). It is prefetched right after mount, so
 * the first tap opens instantly.
 */
const ThemeModeMenu = lazy(() => import('./theme-mode-menu'));

const CURRENT_ICON = { light: Sun, dark: Moon, contrast: Contrast } as const;

/**
 * DESIGN_SPEC §6.1 — the shell's end-of-bar controls: exactly two 44x44 targets,
 * one row, never a second toolbar. The language button shows the *target*
 * language code (`EN` while Persian is active) so the affordance is unambiguous
 * without a label.
 *
 * The theme control used to be a sun/moon toggle. It is now a disclosure that
 * opens the three-mode picker (Light / Dark / High contrast): a toggle cannot
 * express three states, and the trigger icon reports the mode in force rather than
 * the mode a click would switch to. `radiogroup` semantics live in the panel;
 * this button is its disclosure owner (`aria-expanded`/`aria-controls`), `Escape`
 * closes it, a pointer-down outside closes it, and focus returns to the trigger on
 * close.
 *
 * Both layouts mount this component (`MerchantLayout`, `StorefrontLayout`) — the
 * auth and onboarding entry screens do as well — so the picker appears wherever
 * the bar does, with no per-page change.
 */
export function ToolbarControls() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const currentLang = normalizeLanguage(i18n.language);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);

  // The trigger keeps the shell's `app.themeToggle` label: it is an eager key, it
  // never depends on the lazy bundle having arrived, and the panel itself is
  // labelled with the v070 `theme.mode.group` copy.
  const pickerLabel = t('app.themeToggle');

  useEffect(() => {
    void import('./theme-mode-menu');
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const closePanel = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      wrapper.current?.querySelector<HTMLElement>('[data-theme-picker-trigger]')?.focus();
    }
  };

  const handleSelect = (mode: ThemeMode) => {
    setTheme(mode);
  };

  const handleToggleLanguage = () => {
    setAppLanguage(currentLang === 'fa' ? 'en' : 'fa');
  };

  const CurrentIcon = CURRENT_ICON[theme];

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleToggleLanguage}
        aria-label={t('app.languageToggle')}
        className="min-w-11 px-2.5"
      >
        <Languages className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span>{currentLang === 'fa' ? 'EN' : 'فا'}</span>
      </Button>
      <div
        ref={wrapper}
        className="relative"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation();
            closePanel(true);
          }
        }}
      >
        <Button
          type="button"
          variant="outline"
          size="icon"
          data-theme-picker-trigger=""
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={pickerLabel}
          onClick={() => setOpen((current) => !current)}
        >
          <CurrentIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
        {open ? (
          <Suspense fallback={null}>
            <ThemeModeMenu
              id={panelId}
              current={theme}
              onSelect={handleSelect}
              onClose={() => closePanel(true)}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
