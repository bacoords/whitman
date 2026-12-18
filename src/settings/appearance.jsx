import React, { createContext, useContext, useLayoutEffect } from 'react';
import { useMediaQuery } from '@wordpress/compose';
import { ThemeProvider } from '@wordpress/theme';

export const AppearanceContext = createContext(null);
const darkColors = { background: '#1d1e21', primary: '#94afff' };

export function AppTheme({ appearance, onChange, children }) {
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const dark = appearance.theme === 'system' ? systemDark : appearance.theme === 'dark';
  const scheme = dark ? 'dark' : 'light';
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = scheme;
  }, [scheme]);

  return <AppearanceContext.Provider value={{ appearance, onChange, scheme }}>
    <ThemeProvider isRoot color={dark ? darkColors : undefined}>
      {children}
    </ThemeProvider>
  </AppearanceContext.Provider>;
}

// BlockCanvas portals into another document. Inherit the WordPress theme through
// React and apply it to that document's root, including native form controls.
export function CanvasTheme({ children }) {
  const { scheme } = useContext(AppearanceContext);
  return <ThemeProvider isRoot>
    <style>{`:root { color-scheme: ${scheme}; }`}</style>
    {children}
  </ThemeProvider>;
}
