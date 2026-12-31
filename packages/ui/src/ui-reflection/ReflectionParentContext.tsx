'use client';

import React, { useContext, useDebugValue, PropsWithChildren } from 'react';

/**
 * React context for providing parent component IDs in the UI reflection system.
 * This enables automatic parent-child relationships without manual prop passing.
 */
export const ReflectionParentContext = React.createContext<string | null>(null);

// Add a display name for better debugging
ReflectionParentContext.displayName = 'ReflectionParentContext';

/**
 * Hook to access the current parent component's ID from context
 */
export function useReflectionParent() {
  const context = useContext(ReflectionParentContext);
  // DevTools only needs the raw ID. Avoid subscribing every registered child to i18n.
  useDebugValue(context);
  return context;
}

/**
 * Provide the parent ID to descendant registrations.
 */
export function ReflectionParentProvider({ 
  children, 
  value 
}: PropsWithChildren<{ value: string | null }>) {
  return (
    <ReflectionParentContext value={value}>
      {children}
    </ReflectionParentContext>
  );
}

/**
 * HOC that wraps a component with ReflectionParentProvider
 */
export function withReflectionParent<P extends object>(
  Component: React.ComponentType<P>,
  parentId: string
) {
  return function WrappedComponent(props: P) {
    return (
      <ReflectionParentProvider value={parentId}>
        <Component {...props} />
      </ReflectionParentProvider>
    );
  };
}
