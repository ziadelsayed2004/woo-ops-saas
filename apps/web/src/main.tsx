import './codzhub-theme.css';
import './main.css';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OpsTheme } from './opsTheme';
import { App } from './App';

function AppShell() {
  const [locale, setLocale] = useState<'ar' | 'en'>(
    () => (localStorage.getItem('woo-ops-locale') as 'ar' | 'en') ?? 'ar',
  );
  const direction = locale === 'ar' ? 'rtl' : 'ltr';
  const changeLocale = (next: 'ar' | 'en') => {
    setLocale(next);
    localStorage.setItem('woo-ops-locale', next);
    localStorage.setItem('woo-ops-direction', next === 'ar' ? 'rtl' : 'ltr');
  };
  const toggleLocale = () => changeLocale(locale === 'ar' ? 'en' : 'ar');
  document.documentElement.lang = locale;
  document.documentElement.dir = direction;
  return (
    <OpsTheme direction={direction}>
      <App
        locale={locale}
        direction={direction}
        onToggleLocale={toggleLocale}
        onLocaleChange={changeLocale}
      />
    </OpsTheme>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppShell />
  </StrictMode>,
);
