import { getAdminCopy, translate as tr } from './i18n';
import type { AdminLocale, AdminSection } from './AdminWorkspaces';

export const adminLabel = (section: AdminSection, locale: AdminLocale): string =>
  section === 'users'
    ? tr(locale, 'userManagement.title')
    : section === 'members'
      ? tr(locale, 'inline.admin.customers')
      : getAdminCopy(locale)[section === 'field-mappings' ? 'mappings' : section];

export const sessionExpiredLabel = (locale: AdminLocale): string =>
  getAdminCopy(locale).sessionExpired;
