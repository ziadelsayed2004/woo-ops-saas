import { translate, type AppLocale } from './i18n';

export const manualStatusLabel = (status: unknown, locale: AppLocale): string => {
  if (status === 'cancelled') return translate(locale, 'inline.app.manualStatusCancelled');
  if (status === 'confirmed') return translate(locale, 'inline.app.manualStatusConfirmed');
  return '—';
};
