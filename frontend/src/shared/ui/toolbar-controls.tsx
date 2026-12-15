import { useTranslation } from 'react-i18next';
import { normalizeLanguage, setAppLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { useTheme } from '@/shared/lib/theme-context';
import { Languages, Moon, Sun } from '@/shared/ui/icons';
import { Button } from './button';

/**
 * v0.4.1 §B.1 — the mode in force, drawn as a sun or a moon.
 *
 * The icon mirrors the state the button announces (`aria-pressed={theme === 'dark'}`)
 * rather than the state a tap would switch to: a low-vision user who reads the
 * glyph and a screen-reader user who hears "pressed" must get the same answer.
 */
const MODE_ICON = { light: Sun, dark: Moon } as const;

/**
 * DESIGN_SPEC §6.1 — the shell's end-of-bar controls: exactly two 44x44 targets,
 * one row, never a second toolbar. The language button shows the *target*
 * language code (`EN` while Persian is active) so the affordance is unambiguous.
 *
 * v0.4.1 §B.1/§B.2 — the theme control is a single-click light ⇄ dark toggle
 * again: `aria-pressed` reports whether dark is in force, the eager
 * `app.themeToggle` string is its accessible name (both locales already carry it),
 * and one tap writes the choice and haptics. The three-state disclosure that
 * replaced it in v0.4.0 is gone together with its picker panel, its lazy copy
 * bundle and the retired `contrast` mode, so nothing in the UI can reach three
 * states and no extra chunk has to be prefetched to draw the header.
 *
 * Both layouts mount this component (`MerchantLayout`, `StorefrontLayout`) — the
 * auth and onboarding entry screens do as well — so the toggle appears wherever
 * the bar does, with no per-page change.
 */
export function ToolbarControls() {
  const { t, i18n } = useTranslation();
  const { theme, toggleTheme } = useTheme();
  const currentLang = normalizeLanguage(i18n.language);
  const isDark = theme === 'dark';

  const handleToggleLanguage = () => {
    setAppLanguage(currentLang === 'fa' ? 'en' : 'fa');
  };

  const handleToggleTheme = () => {
    triggerHaptic('selection');
    toggleTheme();
  };

  const ModeIcon = MODE_ICON[theme];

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
      <Button
        type="button"
        variant="outline"
        size="icon"
        data-theme-toggle=""
        aria-pressed={isDark}
        aria-label={t('app.themeToggle')}
        onClick={handleToggleTheme}
      >
        <ModeIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );
}
