import { Languages, Moon, Sun } from '@/shared/ui/icons';
import { useTranslation } from 'react-i18next';
import { normalizeLanguage, setAppLanguage } from '@/shared/lib/i18n';
import { useTheme } from '@/shared/lib/theme-context';
import { Button } from './button';

/**
 * DESIGN_SPEC §6.1 — the shell's end-of-bar controls: exactly two 44x44 targets,
 * one row, never a second toolbar. The language button shows the *target*
 * language code (`EN` while Persian is active) so the affordance is unambiguous
 * without a label; the theme button is a pure icon toggle.
 */
export function ToolbarControls() {
  const { t, i18n } = useTranslation();
  const { theme, toggleTheme } = useTheme();
  const currentLang = normalizeLanguage(i18n.language);

  const handleToggleLanguage = () => {
    setAppLanguage(currentLang === 'fa' ? 'en' : 'fa');
  };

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
        onClick={toggleTheme}
        aria-label={t('app.themeToggle')}
      >
        {theme === 'dark' ? (
          <Sun className="size-4" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Moon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}
