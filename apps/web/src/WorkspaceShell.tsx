import './WorkspaceShell.css';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  AppBar,
  Box,
  Button,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  type SlideProps,
  Stack,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import AddShoppingCartOutlined from '@mui/icons-material/AddShoppingCartOutlined';
import AnalyticsOutlined from '@mui/icons-material/AnalyticsOutlined';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import DashboardOutlined from '@mui/icons-material/DashboardOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import HubOutlined from '@mui/icons-material/HubOutlined';
import LanguageOutlined from '@mui/icons-material/LanguageOutlined';
import LogoutOutlined from '@mui/icons-material/LogoutOutlined';
import StorefrontOutlined from '@mui/icons-material/StorefrontOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import AutoAwesome from '@mui/icons-material/AutoAwesome';
import ManageAccountsOutlined from '@mui/icons-material/ManageAccountsOutlined';
import MapOutlined from '@mui/icons-material/MapOutlined';
import MenuIcon from '@mui/icons-material/Menu';
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import ShoppingBagOutlined from '@mui/icons-material/ShoppingBagOutlined';
import SyncOutlined from '@mui/icons-material/SyncOutlined';
import { getShellCopy } from './i18n';
import { CodzHubBrand } from './CodzHubBrand';
import { ThemeToggle } from './opsTheme';

export type ShellNavigationItem = {
  id: string;
  label: string;
  group: 'workspace' | 'management';
};

const badgeFor = (id: string) => (id === 'woo-plus' ? 'PLUS' : id === 'crm' ? 'CRM' : '');

const navigationName = ({ id, label }: ShellNavigationItem) => `${label} ${badgeFor(id)}`.trim();

const iconFor = (id: string): ReactNode =>
  ({
    overview: <DashboardOutlined />,
    orders: <ShoppingBagOutlined />,
    catalog: <ShoppingBagOutlined />,
    manual: <AddShoppingCartOutlined />,
    exports: <ReceiptLongOutlined />,
    documents: <DescriptionOutlined />,
    analytics: <AnalyticsOutlined />,
    finance: <LockOutlined />,
    'woo-plus': <StorefrontOutlined />,
    connections: <HubOutlined />,
    'field-mappings': <MapOutlined />,
    settings: <SettingsOutlined />,
    members: <ManageAccountsOutlined />,
    crm: <GroupsOutlined />,
    users: <ManageAccountsOutlined />,
    operations: <SyncOutlined />,
  })[id] ?? <DashboardOutlined />;

export function WorkspaceShell({
  direction,
  locale,
  userEmail,
  active,
  view,
  navigation,
  onNavigate,
  onToggleLocale,
  onLogout,
  onCreateManual,
  canCreateManual = true,
  children,
}: {
  direction: 'rtl' | 'ltr';
  locale: 'ar' | 'en';
  userEmail: string;
  active: string;
  view: string;
  navigation: readonly ShellNavigationItem[];
  onNavigate: (id: string) => void;
  onToggleLocale: () => void;
  onLogout: () => void;
  onCreateManual: () => void;
  canCreateManual?: boolean;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const desktop = useMediaQuery('(min-width: 900px)');
  useLayoutEffect(() => {
    if (desktop) setMobileOpen(false);
  }, [desktop]);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [view]);
  const copy = getShellCopy(locale);
  const drawerAnchor = direction === 'rtl' ? 'right' : 'left';
  // The paper uses a physical anchor. Override MUI's RTL mirroring for the slide.
  const mobileDrawerTransition: Pick<SlideProps, 'direction'> = {
    direction: drawerAnchor === 'right' ? 'left' : 'right',
  };

  const toolbarActions = (
    <div className="workspace-shell__toolbar-actions">
      <Tooltip title={copy.switchLanguage}>
        <IconButton
          aria-label={copy.switchLanguage}
          onClick={() => {
            setMobileOpen(false);
            onToggleLocale();
          }}
          size="small"
          className="workspace-shell__language"
        >
          <LanguageOutlined />
        </IconButton>
      </Tooltip>
      <ThemeToggle locale={locale} />
      <Tooltip title={copy.signOut}>
        <IconButton
          aria-label={copy.signOut}
          onClick={onLogout}
          className="workspace-shell__logout"
        >
          <LogoutOutlined />
        </IconButton>
      </Tooltip>
    </div>
  );

  const drawer = (mobile = false) => (
    <Stack
      component="nav"
      aria-label={copy.primaryNavigation}
      className="workspace-shell__navigation"
    >
      <Toolbar
        className={`workspace-shell__brand ${collapsed && !mobile ? 'workspace-shell__brand--collapsed' : ''}`}
      >
        <CodzHubBrand compact={collapsed && !mobile} />
      </Toolbar>
      <Divider />
      <Box className="workspace-shell__navigation-scroll">
        {(['workspace', 'management'] as const).map((group) => (
          <Box key={group} className="workspace-shell__group">
            {(!collapsed || mobile) && (
              <Typography variant="overline" className="workspace-shell__group-label">
                {copy[group]}
              </Typography>
            )}
            <List disablePadding>
              {navigation
                .filter((item) => item.group === group)
                .map((item) => (
                  <ListItem key={item.id} disablePadding>
                    <Tooltip
                      title={collapsed && !mobile ? navigationName(item) : ''}
                      placement="left"
                    >
                      <ListItemButton
                        data-testid={`navigation-${item.id}`}
                        aria-label={collapsed && !mobile ? navigationName(item) : undefined}
                        selected={active === item.id}
                        aria-current={active === item.id ? 'page' : undefined}
                        onClick={() => {
                          onNavigate(item.id);
                          if (mobile) setMobileOpen(false);
                        }}
                        className={[
                          'workspace-shell__navigation-item',
                          (item.id === 'finance' || item.id === 'woo-plus' || item.id === 'crm') &&
                            `workspace-shell__navigation-item--featured workspace-shell__navigation-item--${item.id}`,
                          collapsed && !mobile && 'workspace-shell__navigation-item--collapsed',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <ListItemIcon
                          data-testid={`navigation-${item.id}-icon`}
                          className="workspace-shell__item-icon"
                        >
                          {iconFor(item.id)}
                        </ListItemIcon>
                        {(!collapsed || mobile) && (
                          <ListItemText
                            primary={item.label}
                            className="workspace-shell__item-text"
                          />
                        )}
                        {badgeFor(item.id) && (!collapsed || mobile) && (
                          <span dir="ltr" className="workspace-shell__plus-badge">
                            {badgeFor(item.id)}
                          </span>
                        )}
                        {item.id === 'finance' && (
                          <AutoAwesome
                            className="workspace-shell__finance-sparkles"
                            aria-hidden="true"
                          />
                        )}
                      </ListItemButton>
                    </Tooltip>
                  </ListItem>
                ))}
            </List>
          </Box>
        ))}
      </Box>
      <Divider />
      <Stack className="workspace-shell__footer">
        {!mobile && (
          <Tooltip title={collapsed ? copy.expandSidebar : copy.collapseSidebar} placement="left">
            <Button
              variant="outlined"
              color="inherit"
              onClick={() => setCollapsed((value) => !value)}
              aria-label={collapsed ? copy.expandSidebar : copy.accountAndCollapse}
              data-testid="sidebar-account-toggle"
              className={`workspace-shell__account-toggle ${collapsed ? 'workspace-shell__account-toggle--collapsed' : ''}`}
            >
              {!collapsed && (
                <Typography
                  component="span"
                  variant="caption"
                  dir="ltr"
                  title={userEmail}
                  className="workspace-shell__account-email"
                >
                  {userEmail}
                </Typography>
              )}
              <Box component="span" aria-hidden="true" className="workspace-shell__account-chevron">
                {collapsed ? (
                  direction === 'rtl' ? (
                    <ChevronLeft />
                  ) : (
                    <ChevronRight />
                  )
                ) : direction === 'rtl' ? (
                  <ChevronRight />
                ) : (
                  <ChevronLeft />
                )}
              </Box>
            </Button>
          </Tooltip>
        )}
        {mobile && (
          <>
            {toolbarActions}
            <Typography
              variant="caption"
              dir="ltr"
              title={userEmail}
              className="workspace-shell__mobile-email"
            >
              {userEmail}
            </Typography>
          </>
        )}
      </Stack>
    </Stack>
  );

  return (
    <Box dir={direction} className="workspace-shell__frame">
      <AppBar
        position="static"
        color="inherit"
        elevation={0}
        className={`workspace-shell__app-bar liquid-glass workspace-shell__offset--${collapsed ? 'collapsed' : 'expanded'}`}
      >
        <Toolbar className="workspace-shell__toolbar">
          <div className="workspace-shell__toolbar-start">
            <IconButton
              onClick={() => setMobileOpen(true)}
              aria-label={copy.openMenu}
              className="workspace-shell__mobile-menu"
            >
              <MenuIcon />
            </IconButton>
            <Button
              variant="contained"
              size="small"
              onClick={onCreateManual}
              disabled={!canCreateManual}
              className="workspace-shell__create-order"
            >
              {copy.createManualOrder}
            </Button>
          </div>
          {desktop && toolbarActions}
          <div className="workspace-shell__mobile-brand">
            <CodzHubBrand />
          </div>
        </Toolbar>
      </AppBar>
      <Drawer
        key={direction}
        variant="temporary"
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        anchor={drawerAnchor}
        slotProps={{
          paper: { dir: direction, className: 'liquid-glass liquid-glass--overlay' },
          transition: mobileDrawerTransition,
        }}
        ModalProps={{ keepMounted: false }}
        className="workspace-shell__mobile-drawer"
      >
        {drawer(true)}
      </Drawer>
      <Drawer
        variant="permanent"
        slotProps={{ paper: { className: 'liquid-glass' } }}
        anchor={drawerAnchor}
        open
        className={`workspace-shell__desktop-drawer workspace-shell__drawer--${collapsed ? 'collapsed' : 'expanded'}`}
      >
        {drawer()}
      </Drawer>
      <Box
        component="main"
        ref={main}
        tabIndex={0}
        className={`workspace-shell__main workspace-shell__offset--${collapsed ? 'collapsed' : 'expanded'}`}
      >
        <Box className="workspace-shell__content">{children}</Box>
      </Box>
    </Box>
  );
}
