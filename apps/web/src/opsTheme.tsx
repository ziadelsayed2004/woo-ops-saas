import './opsTheme.css';
import './liquid-glass.css';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  CssBaseline,
  IconButton,
  ThemeProvider,
  Tooltip,
  createTheme,
  useMediaQuery,
} from '@mui/material';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import { translate } from './i18n';

type Mode = 'dark' | 'light';
const themePreference = 'codzhub-ops-theme';
const ThemeModeContext = createContext({ mode: 'dark' as Mode, toggle: () => {} });

const palette = {
  dark: {
    primary: '#87b5ff',
    onPrimary: '#06132a',
    primaryHover: '#a8c8ff',
    text: '#eef2f9',
    muted: '#adb8c9',
    canvas: '#101319',
    paper: '#202631',
    border: 'rgba(202, 218, 243, 0.16)',
    success: '#7be7b7',
    warning: '#f0c67b',
    error: '#ff9fae',
    info: '#93c5ff',
  },
  light: {
    primary: '#1e60cf',
    onPrimary: '#ffffff',
    primaryHover: '#184fae',
    text: '#14223c',
    muted: '#52647d',
    canvas: '#eef0f4',
    paper: '#ffffff',
    border: 'rgba(48, 75, 120, 0.18)',
    success: '#127448',
    warning: '#875500',
    error: '#b32e48',
    info: '#165ca8',
  },
};

const createOpsTheme = (mode: Mode, direction: 'rtl' | 'ltr', reducedMotion: boolean) => {
  const colors = palette[mode];
  return createTheme({
    direction,
    shape: { borderRadius: 12 },
    typography: {
      fontFamily: '"Cairo", system-ui, sans-serif',
      h4: { fontWeight: 700, lineHeight: 1.28 },
      h5: { fontWeight: 700 },
      h6: { fontWeight: 700 },
      subtitle1: { fontWeight: 700 },
    },
    palette: {
      mode,
      primary: { main: colors.primary, contrastText: colors.onPrimary, dark: colors.primaryHover },
      background: { default: colors.canvas, paper: colors.paper },
      text: { primary: colors.text, secondary: colors.muted },
      divider: colors.border,
      success: { main: colors.success },
      warning: { main: colors.warning },
      error: { main: colors.error },
      info: { main: colors.info },
    },
    transitions: {
      easing: {
        easeOut: 'cubic-bezier(0.22, 1, 0.36, 1)',
        easeInOut: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      },
      duration: {
        shortest: reducedMotion ? 0 : 105,
        shorter: reducedMotion ? 0 : 125,
        short: reducedMotion ? 0 : 145,
        standard: reducedMotion ? 0 : 145,
        complex: reducedMotion ? 0 : 180,
        enteringScreen: reducedMotion ? 0 : 145,
        leavingScreen: reducedMotion ? 0 : 105,
      },
    },
    components: {
      MuiButton: { defaultProps: { disableElevation: true } },
      MuiDialog: { defaultProps: { transitionDuration: reducedMotion ? 0 : 125 } },
    },
  });
};

export function OpsTheme({
  direction,
  children,
}: {
  direction: 'rtl' | 'ltr';
  children: ReactNode;
}) {
  const [mode, setMode] = useState<Mode>(() =>
    localStorage.getItem(themePreference) === 'light' ? 'light' : 'dark',
  );
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const theme = useMemo(
    () => createOpsTheme(mode, direction, reducedMotion),
    [mode, direction, reducedMotion],
  );
  const context = useMemo(
    () => ({
      mode,
      toggle: () => setMode((current) => (current === 'dark' ? 'light' : 'dark')),
    }),
    [mode],
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode;
    localStorage.setItem(themePreference, mode);
  }, [mode]);
  return (
    <ThemeModeContext.Provider value={context}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ThemeModeContext.Provider>
  );
}

export function ThemeToggle({ locale }: { locale: 'ar' | 'en' }) {
  const { mode, toggle } = useContext(ThemeModeContext);
  const label = translate(locale, mode === 'dark' ? 'theme.light' : 'theme.dark');
  return (
    <Tooltip title={label}>
      <IconButton aria-label={label} onClick={toggle} size="small" className="ops-theme-toggle">
        {mode === 'dark' ? <LightModeOutlined /> : <DarkModeOutlined />}
      </IconButton>
    </Tooltip>
  );
}
