'use client';

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import { useTheme } from 'next-themes';

interface BlockNoteMantineThemeProps {
  children: ReactNode;
  /** Override theme when the host editor pins a fixed appearance (e.g. light-only designer). */
  colorScheme?: 'light' | 'dark';
}

/**
 * Local Mantine theme boundary for BlockNote editors.
 *
 * BlockNote (`@blocknote/mantine`) is the only consumer of `@mantine/core` in the
 * application. Scoping `MantineProvider` and `@mantine/core/styles.css` here keeps
 * ~33 KB gzipped CSS and Mantine's JS runtime out of the root layout for every
 * non-editor route (sign-in, ticket list, client/contact lists, dashboard, etc.).
 */
export function BlockNoteMantineTheme({ children, colorScheme }: BlockNoteMantineThemeProps) {
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const appearance = colorScheme ?? (mounted && resolvedTheme === 'dark' ? 'dark' : 'light');

  return (
    <MantineProvider forceColorScheme={appearance}>
      {children}
    </MantineProvider>
  );
}
