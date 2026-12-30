'use client';

import React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../lib/utils';
import { AutomationProps } from '../ui-reflection/types';

export const tooltipSurface = "z-[9999] overflow-hidden rounded-md px-2.5 py-1.5 text-xs font-medium text-[rgb(var(--color-text-50))] bg-[rgb(var(--color-text-800))] dark:bg-[rgb(var(--color-border-100))] dark:text-[rgb(var(--color-text-900))] dark:border dark:border-[rgb(var(--color-border-300))] shadow-sm";

interface TooltipProps extends AutomationProps { // Include AutomationProps here
  content: React.ReactNode;
  children: React.ReactNode;
  className?: string; // Add className prop for TooltipContent styling
  side?: TooltipPrimitive.TooltipContentProps['side'];
  align?: TooltipPrimitive.TooltipContentProps['align'];
  sideOffset?: TooltipPrimitive.TooltipContentProps['sideOffset'];
  /** Controlled open state (e.g. to gate the tooltip on truncation). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Hover delay before the tooltip opens (ms). */
  delayDuration?: number;
}

export const Tooltip = ({ // Removed AutomationProps from here as it's in the interface
  content,
  children,
  className,
  side,
  align,
  sideOffset = 6, // Default offset like Radix
  open,
  onOpenChange,
  delayDuration,
  ...props // Pass down automation props if needed, though Radix might handle accessibility
}: TooltipProps) => {
  // Removed useState, useCallback, useRef, handleMouseMove

  return (
    <TooltipPrimitive.Provider delayDuration={delayDuration}>
      <TooltipPrimitive.Root open={open} onOpenChange={onOpenChange} delayDuration={delayDuration}>
        <TooltipPrimitive.Trigger asChild>
          {children}
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            sideOffset={sideOffset}
            side={side}
            align={align}
            className={cn(
              tooltipSurface,
              "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-100",
              className // Allow overriding/extending styles
            )}
            {...props} // Spread any remaining props, potentially for data attributes
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
};
