'use client'; // Added directive

import React, { useMemo, useRef, useEffect, useLayoutEffect, useState, useContext } from 'react';
import { ArrowUpDown } from 'lucide-react';
import { useRegisterUIComponent } from '../ui-reflection/useRegisterUIComponent';
import { UIStateContext } from '../ui-reflection/UIStateContext';
import { DataTableComponent, TextComponent } from '../ui-reflection/types';
import { useRegisterChild } from '../ui-reflection/useRegisterChild';
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  flexRender,
  ColumnDef,
  ColumnSizingInfoState,
  ColumnSizingState,
  Row,
  SortingFn,
  SortingState,
} from '@tanstack/react-table';
import { ColumnDefinition, DataTableProps } from '@alga-psa/types';
import {
  ColumnLayoutContext,
  MIN_COLUMN_WIDTH,
  computeColumnFit,
  getColumnId,
  getColumnKinds,
  getColumnLayout,
  getColumnSizeConfig,
  withUniqueColumnIds,
} from './dataTableColumnFit';
import { applyColumnVisibilityAndOrder } from './dataTableColumnState';
import { cn } from '../lib/utils';
import Pagination from './Pagination';
import { Tooltip, tooltipSurface } from './Tooltip';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { HiddenColumnsToggle, MIN_LABELLED_HEADER_WIDTH } from './HiddenColumnsToggle';
import { useTranslation } from '../lib/i18n/client';
import { useDataTablePageSizePreference } from './DataTablePreferences';
import { usePersistedTableState } from './usePersistedTableState';
import { useColumnContentWidths } from './useColumnContentWidths';
import { useTableCard } from './useTableCard';
import '../styles/data-table.css';

const NOT_RESIZING: ColumnSizingInfoState = {
  columnSizingStart: [],
  deltaOffset: null,
  deltaPercentage: null,
  isResizingColumn: false,
  startOffset: null,
  startSize: null,
};

const DEFAULT_ITEMS_PER_PAGE_VALUES = ['10', '25', '50', '100'];

const isValidPageSizePreference = (
  value: unknown,
  options?: Array<{ value: string }>
): value is number => Number.isInteger(value) && (value as number) > 0 &&
  (options || DEFAULT_ITEMS_PER_PAGE_VALUES.map(value => ({ value })))
    .some(option => Number(option.value) === value);

// Helper function to get nested property value
const getNestedValue = (obj: unknown, path: string | string[]): unknown => {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }

  // If path is a string and doesn't contain dots, access directly
  if (typeof path === 'string' && !path.includes('.')) {
    return (obj as Record<string, unknown>)[path];
  }

  // For dot notation or array paths
  const keys = Array.isArray(path) ? path : path.split('.');
  return keys.reduce((acc: unknown, key: string) => {
    if (acc && typeof acc === 'object' && key in acc) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
};

const extractTextFromReactNode = (node: React.ReactNode): string => {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }

  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }

  if (Array.isArray(node)) {
    return node.map(extractTextFromReactNode).filter(Boolean).join(' ');
  }

  if (React.isValidElement(node)) {
    const resultProps = node.props as { children?: React.ReactNode };
    return extractTextFromReactNode(resultProps.children);
  }

  return '';
};

// Helper function to extract display text from column render function
const getDisplayText = (columnDef: ColumnDefinition<any> | undefined, cellValue: unknown, renderResult: React.ReactNode): string => {
  if (!columnDef || !columnDef.render) {
    // No custom render, use the raw value
    return typeof cellValue === 'string' ? cellValue : String(cellValue || '');
  }

  // If render returns a string, use it directly
  if (typeof renderResult === 'string') {
    return renderResult;
  }
  
  const renderedText = extractTextFromReactNode(renderResult);
  if (renderedText) {
    return renderedText;
  }
  
  // Fallback: use the original value with N/A handling
  if (cellValue === null || cellValue === undefined || cellValue === '') {
    return 'N/A';
  }
  
  return String(cellValue);
};

// The date shapes that actually reach this table: ISO dates/timestamps,
// plain M/D/YYYY, and month-name dates ('Jan 30, 2026', 'January 30 2026',
// 'Mon, Jan 30, 2026'), which is how most date columns here are formatted.
const MONTH_NAME =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?' +
  '|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY_NAME =
  '(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?' +
  '|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
const DATE_LIKE_VALUE = new RegExp(
  [
    `^\\d{4}-\\d{2}-\\d{2}([T ]|$)`,
    `^\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b`,
    `^(?:${WEEKDAY_NAME},?\\s+)?${MONTH_NAME}\\.?\\s+\\d{1,2},?\\s+\\d{4}\\b`,
    `^\\d{1,2}\\s+${MONTH_NAME}\\.?,?\\s+\\d{4}\\b`,
  ].join('|'),
  'i',
);

// Custom case-insensitive sorting function for all columns
const caseInsensitiveSort: SortingFn<any> = (rowA, rowB, columnId) => {
  const a = rowA.getValue(columnId);
  const b = rowB.getValue(columnId);

  // Try to parse as dates - if both are valid dates, compare as timestamps.
  // Strings only qualify when they actually look like a date: V8 half-parses
  // plenty of ordinary text ('FTS-00049' becomes the year 2049, 'FTS-00050'
  // the year 1950), which gave text columns an order nobody asked for. The
  // gate has to stay wide enough for real formatted dates, or date columns
  // silently fall back to alphabetical ('Apr' before 'Jan').
  const parseDate = (val: unknown): Date | null => {
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    if (typeof val === 'number') {
      const d = new Date(val);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof val === 'string' && DATE_LIKE_VALUE.test(val.trim())) {
      const d = new Date(val);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  };
  const aDate = parseDate(a);
  const bDate = parseDate(b);

  if (aDate && !isNaN(aDate.getTime()) && bDate && !isNaN(bDate.getTime())) {
    return aDate.getTime() - bDate.getTime();
  }

  return String(a ?? '').toLowerCase().localeCompare(String(b ?? '').toLowerCase());
};

interface OverflowTooltipProps {
  text?: string;
  children: React.ReactNode;
  className?: string;
}

const isElementOverflowing = (element: HTMLElement): boolean => (
  element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1
);

const hasOverflow = (element: HTMLElement): boolean => {
  if (isElementOverflowing(element)) {
    return true;
  }

  // sr-only labels are clipped 1px boxes by design, not truncated content.
  return Array.from(element.querySelectorAll<HTMLElement>('*'))
    .some((child) => !child.closest('.sr-only') && isElementOverflowing(child));
};

const isEditableElement = (element: HTMLElement): boolean => (
  element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable
);

// Only allocate a floating element, observers and document handlers for the
// truncated cell in use. Keep children mounted across edits and hover changes.
function CellTooltip({ anchor, text, close, cancelClose, delayClose }: {
  anchor: HTMLDivElement;
  text: string;
  close: () => void;
  cancelClose: () => void;
  delayClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const id = React.useId();
  useEffect(() => {
    const box = ref.current!;
    let disposed = false;
    const stop = autoUpdate(anchor, box, async () => {
      const { x, y } = await computePosition(anchor, box, {
        strategy: 'fixed', placement: 'top', middleware: [offset(6), flip(), shift({ padding: 8 })],
      });
      if (!disposed) Object.assign(box.style, { left: x + 'px', top: y + 'px', visibility: 'visible' });
    });
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    anchor.setAttribute('aria-describedby', id);
    document.addEventListener('keydown', dismiss);
    document.addEventListener('pointerdown', close);
    return () => {
      disposed = true;
      stop();
      anchor.removeAttribute('aria-describedby');
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('pointerdown', close);
    };
  }, [anchor, id, close]);
  return createPortal(
    <div id={id} ref={ref} role="tooltip" onPointerEnter={cancelClose} onPointerLeave={delayClose}
      className={`${tooltipSurface} fixed invisible max-w-[min(32rem,90vw)] break-words`}>
      {text}
    </div>, document.body,
  );
}

interface CellTooltipHandlers {
  onPointerEnter: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave: React.PointerEventHandler<HTMLDivElement>;
  onPointerDown: React.PointerEventHandler<HTMLDivElement>;
  onFocus: React.FocusEventHandler<HTMLDivElement>;
  onBlur: React.FocusEventHandler<HTMLDivElement>;
}

const CELL_BASE_CLASS =
  'h-8 max-w-0 overflow-hidden border-r border-[rgb(var(--color-border-200)/0.7)] px-3 py-1.5 text-[13px] leading-4 text-[rgb(var(--color-text-700))] align-middle first:pl-4 last:border-r-0 last:pr-4';

function readCellTooltipText(element: HTMLDivElement): string {
  if (element.dataset.noTip !== undefined) return '';
  return element.dataset.tip ?? element.textContent ?? '';
}

/** Text that shows its full wording in a tooltip only while it is cut off. */
export const OverflowTooltipSpan = ({ text, children, className }: OverflowTooltipProps) => {
  const contentRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setOpen(false);
      return;
    }
    const element = contentRef.current;
    if (text && element && hasOverflow(element)) {
      setOpen(true);
    }
  };

  const content = (
    <span ref={contentRef} className={className}>
      {children}
    </span>
  );

  if (!text) {
    return content;
  }

  return (
    <Tooltip content={text} open={open} onOpenChange={handleOpenChange}>
      {content}
    </Tooltip>
  );
};

// Component to register table cell content with UI reflection system
interface ReflectedTableCellProps {
  id: string;
  content: string;
  children: React.ReactNode;
  className?: string;
  width: number;
  tooltipHandlers: CellTooltipHandlers;
}

function renderCellSurface(
  id: string,
  content: string,
  children: React.ReactNode,
  className: string | undefined,
  width: number,
  tooltipHandlers: CellTooltipHandlers,
) {
  const tooltipText = content && content !== 'N/A' ? content : undefined;
  const noTip = tooltipText === undefined ? '' : undefined;
  const explicitTip =
    tooltipText !== undefined && (typeof children !== 'string' || children !== tooltipText)
      ? tooltipText
      : undefined;

  return (
    <td
      className={className}
      style={{ width }}
      data-automation-id={id}
    >
      <div
        className="alga-table-content"
        data-tip={explicitTip}
        data-no-tip={noTip}
        onPointerEnter={tooltipHandlers.onPointerEnter}
        onPointerLeave={tooltipHandlers.onPointerLeave}
        onPointerDown={tooltipHandlers.onPointerDown}
        onFocus={tooltipHandlers.onFocus}
        onBlur={tooltipHandlers.onBlur}
      >
        {children}
      </div>
    </td>
  );
}

// Fast-path cell when UIStateProvider is not mounted: zero hooks per cell.
const LeanTableCell = React.memo(function LeanTableCell({
  id,
  content,
  children,
  className,
  width,
  tooltipHandlers,
}: ReflectedTableCellProps) {
  return renderCellSurface(id, content, children, className, width, tooltipHandlers);
});

// Pass primitive content and width directly so a parent update can skip static
// cells. A custom renderer returning a fresh element still gets its latest props.
const ReflectedTableCell = React.memo(function ReflectedTableCell({
  id,
  content,
  children,
  className,
  width,
  tooltipHandlers,
}: ReflectedTableCellProps) {
  const updateCellMetadata = useRegisterChild<TextComponent>({
    id: id || '__skip_registration_cell',
    type: 'text',
    text: content
  });

  // Skip the redundant mount-time update; registerComponent already stored `content`.
  const prevContentRef = useRef(content);
  useEffect(() => {
    if (prevContentRef.current !== content) {
      prevContentRef.current = content;
      if (updateCellMetadata && content) {
        updateCellMetadata({ text: content });
      }
    }
  }, [content, updateCellMetadata]);

  return renderCellSurface(id, content, children, className, width, tooltipHandlers);
});

interface DataTableRowProps<T extends object> {
  row: Row<T>;
  rowData: T;
  rowId: string;
  rowIndex: number;
  tableId?: string;
  columnsById: Map<string, ColumnDefinition<T>>;
  compact: boolean;
  hasUiState: boolean;
  onRowClick?: (row: T) => void;
  handleRowClick: (e: React.MouseEvent, row: Row<T>) => void;
  rowClassName?: (row: T) => string;
  rowProps?: (row: T, index: number) => React.HTMLAttributes<HTMLTableRowElement> | undefined;
  expandedRowRender?: (row: T, index: number) => React.ReactNode;
  tooltipHandlers: CellTooltipHandlers;
  columnSizing: ColumnSizingState;
  columnVisibility?: Record<string, boolean>;
  columnOrder?: string[];
  tableColumns: ColumnDef<T>[];
  actionColumnIds: Set<string>;
}

const DataTableRow = React.memo(
  function DataTableRow<T extends object>({
    row,
    rowData,
    rowId,
    rowIndex,
    tableId,
    columnsById,
    actionColumnIds,
    compact,
    hasUiState,
    onRowClick,
    handleRowClick,
    rowClassName,
    rowProps,
    expandedRowRender,
    tooltipHandlers,
  }: DataTableRowProps<T>) {
    const extraRowClass = typeof rowClassName === 'function' ? rowClassName(rowData) : '';
    const extraRowProps = typeof rowProps === 'function' ? rowProps(rowData, rowIndex) : undefined;
    const expanded = expandedRowRender ? expandedRowRender(rowData, rowIndex) : null;
    const visibleCells = row.getVisibleCells();
    const visibleCellCount = visibleCells.length;
    const CellComponent = hasUiState ? ReflectedTableCell : LeanTableCell;

    return (
      <>
        <tr
          {...extraRowProps}
          onClick={onRowClick ? (e) => handleRowClick(e, row) : undefined}
          className={`
                    bg-[rgb(var(--color-card))]
                    ${onRowClick ? 'hover:bg-[rgb(var(--color-border-50)/0.82)] cursor-pointer' : 'cursor-default'}
                    focus-within:bg-[rgb(var(--color-border-50)/0.82)]
                    ${compact ? 'even:bg-[rgb(var(--color-table-row-alt)/0.55)] [&>td]:py-0.5' : ''}
                    ${extraRowClass}
                  `}
        >
          {visibleCells.map((cell, cellIndex): React.JSX.Element => {
            const columnId = cell.column.columnDef.id || cell.column.id;
            const cellValue = cell.getValue();
            const columnDef = columnsById.get(columnId);
            const content = columnDef?.render
              ? columnDef.render(cellValue, rowData, row.index)
              : cellValue as React.ReactNode;
            const cellContent = getDisplayText(columnDef, cellValue, content);
            const cellId = `${tableId}-cell-${rowId}-${columnId}`;
            const cellClassName = columnDef?.cellClassName
              ? `${CELL_BASE_CLASS} ${columnDef.cellClassName}`
              : CELL_BASE_CLASS;

            return (
              <CellComponent
                key={`cell_${rowId}_${columnId}_${cellIndex}`}
                id={cellId}
                content={cellContent}
                className={actionColumnIds.has(columnId) ? cellClassName + ' alga-table-actions' : cellClassName}
                width={cell.column.getSize()}
                tooltipHandlers={tooltipHandlers}
              >
                {content}
              </CellComponent>
            );
          })}
        </tr>
        {expanded ? (
          /* `!border-t-0` beats the tbody's divide-y, which would
             otherwise draw a line between a row and its own detail —
             separating the two things that belong together. The left
             rule does the opposite job: it ties the panel to the row
             above it. */
          <tr
            key={`row_detail_${rowId}`}
            className="!border-t-0 bg-[rgb(var(--color-border-50)/0.4)]"
            data-row-detail=""
            data-automation-id={tableId ? `${tableId}-expanded-${rowId}` : undefined}
          >
            <td colSpan={visibleCellCount} className="p-0">
              <div className="border-l-2 border-[rgb(var(--color-primary-400))] px-4 py-3">
                {expanded}
              </div>
            </td>
          </tr>
        ) : null}
      </>
    );
  },
  (prev, next) =>
    prev.rowData === next.rowData &&
    prev.rowId === next.rowId &&
    prev.rowIndex === next.rowIndex &&
    prev.tableId === next.tableId &&
    prev.tableColumns === next.tableColumns &&
    prev.actionColumnIds === next.actionColumnIds &&
    prev.columnsById === next.columnsById &&
    prev.compact === next.compact &&
    prev.hasUiState === next.hasUiState &&
    prev.onRowClick === next.onRowClick &&
    prev.rowClassName === next.rowClassName &&
    prev.rowProps === next.rowProps &&
    prev.expandedRowRender === next.expandedRowRender &&
    prev.columnSizing === next.columnSizing &&
    prev.columnVisibility === next.columnVisibility &&
    prev.columnOrder === next.columnOrder &&
    prev.tooltipHandlers === next.tooltipHandlers,
) as <T extends object>(props: DataTableRowProps<T>) => React.JSX.Element;

export interface ExtendedDataTableProps<T extends object> extends DataTableProps<T> {
  /** Unique identifier for UI reflection system */
  id?: string;
  /** False when totalItems is only a bounded lower bound. */
  totalItemsExact?: boolean;
  /** Whether the server has a continuation for the current page. */
  hasMorePages?: boolean;
  /** Set false for tables whose id is not a stable table identity. */
  persistPageSize?: boolean;
  /** Show the pager with its page-size choice also where sizes are not remembered (client portal). */
  showPageSizeChoice?: boolean;
  /** A separate action beside each sortable label, e.g. a TableColumnFilter. */
  headerAction?: (columnId: string) => React.ReactNode;
  /** Keep configured columns in a scrollable viewport with sticky headers and compact rows. */
  compact?: boolean;
}

export const DataTable = <T extends object>(props: ExtendedDataTableProps<T>): React.ReactElement => {
  const {
    id,
    data,
    columns: rawColumns,
    headerAction,
    compact = false,
    pagination = true,
    onRowClick,
    currentPage: controlledPage,
    onPageChange,
    pageSize = 10,
    resetPageKey,
    totalItems,
    totalItemsExact = true,
    hasMorePages,
    editableConfig,
    manualSorting = false,
    sortBy,
    sortDirection,
    onSortChange,
    rowClassName,
    rowProps,
    initialSorting,
    onVisibleRowsChange,
    onItemsPerPageChange,
    itemsPerPageOptions,
    expandedRowRender,
    cellsLoading = false,
    persistPageSize = true,
    showPageSizeChoice = false,
    columnSizing: controlledColumnSizing,
    onColumnSizingChange,
    showAllColumns: controlledShowAllColumns,
    onShowAllColumnsChange,
    columnVisibility,
    columnOrder,
  } = props;
  // Check once per table whether UI reflection is active, avoiding 1,000
  // context + effect hook trees when rendering outside UIStateProvider.
  const uiStateContext = useContext(UIStateContext);
  const hasUiState = uiStateContext !== undefined && typeof uiStateContext.registerComponent === 'function';

  // Single table-level overflow tooltip shared across all cells: eliminates
  // per-cell React state, refs, effects and event-handler closures.
  const [activeTooltip, setActiveTooltip] = useState<{ anchor: HTMLDivElement; text: string } | null>(null);
  const activeTooltipRef = useRef(activeTooltip);
  activeTooltipRef.current = activeTooltip;
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelTooltipTimer = React.useCallback(() => {
    clearTimeout(tooltipTimerRef.current);
  }, []);
  const closeTooltip = React.useCallback(() => {
    clearTimeout(tooltipTimerRef.current);
    setActiveTooltip(null);
  }, []);
  const delayCloseTooltip = React.useCallback(() => {
    clearTimeout(tooltipTimerRef.current);
    if (activeTooltipRef.current) {
      tooltipTimerRef.current = setTimeout(() => setActiveTooltip(null), 150);
    }
  }, []);
  useEffect(() => () => clearTimeout(tooltipTimerRef.current), []);

  const tooltipHandlers = useMemo<CellTooltipHandlers>(() => {
    const show = (element: HTMLDivElement) => {
      const text = readCellTooltipText(element);
      const active = document.activeElement;
      if (active instanceof HTMLElement && element.contains(active) && isEditableElement(active)) {
        clearTimeout(tooltipTimerRef.current);
        setActiveTooltip(null);
      } else if (text && element.isConnected && hasOverflow(element)) {
        setActiveTooltip({ anchor: element, text });
      }
    };
    return {
      onPointerEnter: (event) => {
        clearTimeout(tooltipTimerRef.current);
        const element = event.currentTarget;
        if (event.pointerType !== 'touch' && readCellTooltipText(element)) {
          tooltipTimerRef.current = setTimeout(() => show(element), 700);
        }
      },
      onPointerLeave: delayCloseTooltip,
      onPointerDown: closeTooltip,
      onFocus: (event) => {
        clearTimeout(tooltipTimerRef.current);
        show(event.currentTarget);
      },
      onBlur: closeTooltip,
    };
  }, [closeTooltip, delayCloseTooltip]);

  // Paging has two modes. Without `currentPage` the table owns the page and the size: the caller
  // passes rows and nothing else. With `currentPage` the caller owns them, as server paging needs.
  const ownsPage = controlledPage === undefined;
  const currentPage = controlledPage ?? 1;
  // Every downstream lookup (cells, sizing, sorting, visibility) is keyed by column id.
  const inputColumns = useMemo(() => withUniqueColumnIds(rawColumns), [rawColumns]);
  // Caller-controlled visibility and order are applied first, so everything
  // below (auto-fit, sizing, reflection) sees only the columns the caller wants.
  const columns = useMemo(
    () => applyColumnVisibilityAndOrder(inputColumns, columnVisibility, columnOrder),
    [inputColumns, columnVisibility, columnOrder]
  );
  const columnsById = useMemo(() => new Map(columns.map(col => [getColumnId(col), col])), [columns]);
  const { t } = useTranslation('common');
  const defaultItemsPerPageOptions = useMemo(() => [
    { value: '10', label: t('pagination.itemsPerPageOption', { count: 10, defaultValue: '{{count}} items/page' }) },
    { value: '25', label: t('pagination.itemsPerPageOption', { count: 25, defaultValue: '{{count}} items/page' }) },
    { value: '50', label: t('pagination.itemsPerPageOption', { count: 50, defaultValue: '{{count}} items/page' }) },
    { value: '100', label: t('pagination.itemsPerPageOption', { count: 100, defaultValue: '{{count}} items/page' }) },
  ], [t]);
  const pageSizeOptions = useMemo(() => {
    const options = [...(itemsPerPageOptions || defaultItemsPerPageOptions)];
    if (!options.some(option => Number(option.value) === pageSize)) {
      options.push({
        value: String(pageSize),
        label: t('pagination.itemsPerPageOption', { count: pageSize, defaultValue: '{{count}} items/page' }),
      });
    }
    return options.sort((a, b) => Number(a.value) - Number(b.value));
  }, [itemsPerPageOptions, defaultItemsPerPageOptions, pageSize, t]);
  const safeData = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const generatedTableId = React.useId();
  // LEVERAGE: pattern datatable-page-size-state — callers with legacy per-table persistence opt out here to keep one source of truth.
  const supportsPageSizeChange = totalItems === undefined || !!onItemsPerPageChange;
  const pageSizePreference = useDataTablePageSizePreference(persistPageSize && supportsPageSizeChange ? id : undefined);
  const offersPageSize = !!onItemsPerPageChange || pageSizePreference.enabled || showPageSizeChoice;

  // Reference to the table container for measuring available width
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const pagingRef = useRef<HTMLDivElement>(null);
  const suppressNextHeaderSortClickRef = useRef(false);
  const suppressHeaderSortClickTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const suppressNextHeaderSortClick = () => {
    suppressNextHeaderSortClickRef.current = true;
    if (suppressHeaderSortClickTimeoutRef.current) {
      clearTimeout(suppressHeaderSortClickTimeoutRef.current);
    }
    suppressHeaderSortClickTimeoutRef.current = setTimeout(() => {
      suppressNextHeaderSortClickRef.current = false;
      suppressHeaderSortClickTimeoutRef.current = null;
    }, 500);
  };

  useEffect(() => () => {
    if (suppressHeaderSortClickTimeoutRef.current) {
      clearTimeout(suppressHeaderSortClickTimeoutRef.current);
    }
  }, []);
  
  // When true, every column renders and the table scrolls horizontally; otherwise only the
  // columns that fully fit the container are shown (no horizontal overflow).
  // Saved per table id (datatable-show-all-columns:<id>); may be controlled via props.
  // LEVERAGE: pattern datatable-persisted-view-state — column sizing below does the same
  // localStorage + controlled-mirror dance by hand (with column-id filtering); could share usePersistedTableState.
  const [showAllColumns, setShowAllColumns] = usePersistedTableState<boolean>(
    id ? `datatable-show-all-columns:${id}` : null,
    false,
    (raw) => raw === true,
    { controlled: controlledShowAllColumns, onChange: onShowAllColumnsChange }
  );
  // Every column the caller defined, hidden or not: a width remembered for a
  // column a view hides must survive until the column is shown again.
  const columnIds = useMemo(() => inputColumns.map(col => getColumnId(col)), [inputColumns]);

  // Duplicates are suffixed by withUniqueColumnIds, but those ids shift when columns are
  // reordered (and saved widths with them), so callers should still set a unique id.
  const declaredColumnIdsKey = rawColumns.map(col => getColumnId(col)).join('\u0000');
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const columnId of declaredColumnIdsKey.split('\u0000')) {
      if (seen.has(columnId)) duplicates.add(columnId);
      seen.add(columnId);
    }
    if (duplicates.size > 0) {
      console.warn(
        `DataTable${id ? ` "${id}"` : ''}: multiple columns share the same column id (dataIndex): ${[...duplicates].map((d) => `"${d}"`).join(', ')}. ` +
        'Give each column a unique id (or dataIndex).'
      );
    }
  }, [declaredColumnIdsKey, id]);
  // LEVERAGE: pattern datatable-persisted-view-state — see showAllColumns above
  const columnSizingStorageKey = id && !(compact && controlledColumnSizing !== undefined) ? `datatable-column-sizing:${id}` : null;
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [hasLoadedColumnSizing, setHasLoadedColumnSizing] = useState(false);

  // Before paint, like the container width: remembered widths take part in the first fit.
  useLayoutEffect(() => {
    if (compact && !columnSizingStorageKey) return;
    if (!columnSizingStorageKey || typeof window === 'undefined' || !window.localStorage?.getItem) {
      setColumnSizing({});
      setHasLoadedColumnSizing(true);
      return;
    }

    try {
      const stored = window.localStorage.getItem(columnSizingStorageKey);
      const parsed = stored ? JSON.parse(stored) as Record<string, unknown> : {};
      const validColumnIds = new Set(columnIds);
      const nextSizing = Object.fromEntries(
        Object.entries(parsed).filter(([key, value]) => validColumnIds.has(key) && typeof value === 'number' && Number.isFinite(value))
      ) as ColumnSizingState;
      setColumnSizing(nextSizing);
    } catch {
      setColumnSizing({});
    } finally {
      setHasLoadedColumnSizing(true);
    }
  }, [columnIds, columnSizingStorageKey, compact]);

  useEffect(() => {
    if (!hasLoadedColumnSizing || !columnSizingStorageKey || typeof window === 'undefined' || !window.localStorage?.setItem) return;

    window.localStorage.setItem(columnSizingStorageKey, JSON.stringify(columnSizing));
  }, [columnSizing, columnSizingStorageKey, hasLoadedColumnSizing]);

  // Controlled widths win while they are given, and are mirrored into the
  // remembered state so that dropping back to uncontrolled keeps the last
  // widths on screen (and in localStorage) instead of jumping.
  useEffect(() => {
    if (controlledColumnSizing !== undefined) {
      setColumnSizing(controlledColumnSizing);
    }
  }, [controlledColumnSizing]);

  const effectiveColumnSizing: ColumnSizingState = controlledColumnSizing ?? columnSizing;
  const effectiveColumnSizingRef = useRef(effectiveColumnSizing);
  effectiveColumnSizingRef.current = effectiveColumnSizing;
  const onColumnSizingChangeRef = useRef(onColumnSizingChange);
  onColumnSizingChangeRef.current = onColumnSizingChange;

  const [columnSizingInfo, setColumnSizingInfo] = useState<ColumnSizingInfoState>(NOT_RESIZING);
  const columnSizingInfoRef = useRef(columnSizingInfo);
  const handleColumnSizingInfoChange = React.useCallback(
    (updater: ColumnSizingInfoState | ((old: ColumnSizingInfoState) => ColumnSizingInfoState)) => {
      const next = typeof updater === 'function' ? updater(columnSizingInfoRef.current) : updater;
      columnSizingInfoRef.current = next;
      setColumnSizingInfo(next);
    },
    []
  );

  const handleColumnSizingChange = React.useCallback(
    (updater: ColumnSizingState | ((old: ColumnSizingState) => ColumnSizingState)) => {
      const next = typeof updater === 'function' ? updater(effectiveColumnSizingRef.current) : updater;
      // Pressing a column edge without moving it is not a width the person chose.
      const { isResizingColumn, deltaOffset } = columnSizingInfoRef.current;
      if (isResizingColumn && !deltaOffset && !(isResizingColumn in effectiveColumnSizingRef.current)) return;
      effectiveColumnSizingRef.current = next;
      setColumnSizing(next);
      onColumnSizingChangeRef.current?.(next);
    },
    []
  );

  const callerHandlesPageSize = !!onItemsPerPageChange;
  const [{ pageIndex, pageSize: currentPageSize }, setPagination] = React.useState({
    pageIndex: currentPage - 1,
    pageSize,
  });

  // While a column edge is dragged the other columns stand still; the fit runs on release.
  const heldColumnSizingRef = useRef(effectiveColumnSizing);
  if (!columnSizingInfo.isResizingColumn) heldColumnSizingRef.current = effectiveColumnSizing;
  const heldColumnSizing = heldColumnSizingRef.current;

  const actionsTitle = t('common.actions', 'Actions');
  const actionTitles = useMemo(() => (actionsTitle ? [actionsTitle] : []), [actionsTitle]);
  const columnKinds = useMemo(() => getColumnKinds(columns, actionTitles), [columns, actionTitles]);
  const actionColumnIds = useMemo(
    () => new Set(columns.filter((_, index) => columnKinds[index] === 'actions').map(col => getColumnId(col))),
    [columns, columnKinds]
  );

  // Before the fit: the page the table shows says how wide its paging row can get.
  const total = totalItems ?? safeData.length;
  const totalPages = Math.ceil(total / currentPageSize);
  const isResizingColumn = !!columnSizingInfo.isResizingColumn;
  // The room is read before paint, so the first thing on screen is already fitted.
  const { room, width: frameWidth, floor, surplus, read: readCard, endCard } = useTableCard({
    frameRef: tableContainerRef,
    pagingRef,
    pages: totalPages,
    missingDigits: 2 * String(total).length
      - String(pageIndex * currentPageSize + 1).length
      - String(Math.min((pageIndex + 1) * currentPageSize, total)).length,
    hold: isResizingColumn,
  });
  const columnLayout = useMemo<ColumnLayoutContext>(() => getColumnLayout(columns, room), [columns, room]);
  const { measured, measuring, remeasureColumn } = useColumnContentWidths({
    tableRef,
    id,
    columns,
    kinds: columnKinds,
    ready: !compact && room > 0,
    hasRows: safeData.length > 0,
    cellsLoading,
  });

  // Which columns fit the container and how wide each one is (see computeColumnFit for the
  // algorithm). Null until the table is measured, e.g. while it is rendered inside a hidden tab.
  // `showAllColumns` renders the columns that do not fit too, with horizontal scroll.
  const columnFit = useMemo(
    () => !compact && room && !measuring
      ? computeColumnFit(columns, room, columnLayout, {
        actionTitles,
        measured,
        remembered: heldColumnSizing,
        showAll: showAllColumns,
        floor: frameWidth,
      })
      : null,
    [compact, columns, room, frameWidth, columnLayout, actionTitles, measuring, measured, heldColumnSizing, showAllColumns]
  );
  // The card ends with the table when both the table and the rows around it need less than there is.
  const cardWidth = columnFit ? Math.max(columnFit.neededWidth, floor) : room;
  const cardEnds = cardWidth < room;
  const visibleColumnIds = useMemo(
    () => columnFit?.visibleColumnIds ?? columns.map(col => getColumnId(col)),
    [columnFit, columns]
  );

  // The hidden-columns button stands in the header row, and only while columns do not fit.
  const hiddenColumnCount = columnFit?.hiddenCount ?? 0;
  const hasColumnsToggle = hiddenColumnCount > 0;

  // Memoize the initial column configuration to prevent loops
  const columnConfig = useMemo(() => {
    return columns.map((col): { id: string; title: string; dataIndex: string | string[]; hasCustomRender: boolean; visible: boolean } => {
      const colId = getColumnId(col);
      return {
        id: colId,
        title: String(col.title), // Convert ReactNode to string
        dataIndex: col.dataIndex,
        hasCustomRender: !!col.render,
        visible: visibleColumnIds.includes(colId)
      };
    });
  }, [columns, visibleColumnIds]);

  // Register with UI reflection system with stable references
  const updateMetadata = useRegisterUIComponent<DataTableComponent>({
    id: id ? `${id}-table` : '__skip_registration_table',
    type: 'dataTable',
    columns: columnConfig,
    pagination: {
      enabled: pagination,
      currentPage,
      pageSize,
      totalItems: totalItems ?? safeData.length,
      totalItemsExact,
      totalPages: totalItemsExact ? Math.ceil((totalItems ?? safeData.length) / pageSize) : -1
    },
    rowCount: safeData.length,
    visibleRows: safeData.slice(0, pageSize).map((row): { id: string; values: Record<string, unknown> } => ({
      id: ('id' in row) ? (row as { id: string }).id : '',
      values: row as Record<string, unknown>
    })),
    isEditable: !!editableConfig
  });

  // Create stable column definitions, filtering out columns that shouldn't be visible
  const tableColumns = useMemo<ColumnDef<T>[]>(
    () =>
      columns
        .filter(col => {
          const colId = getColumnId(col);
          return visibleColumnIds.includes(colId);
        })
        .map((col): ColumnDef<T> => {
          const colId = getColumnId(col);
          return {
            id: colId,
            accessorFn: (row) => getNestedValue(row, col.dataIndex),
            header: () => col.title,
            sortingFn: caseInsensitiveSort,
            enableSorting: col.sortable !== false,
            enableResizing: true,
            size: columnFit?.widths[colId] ?? getColumnSizeConfig(col, columnLayout).size,
            // The limits of the kind bind the table, not a person dragging a column edge.
            minSize: MIN_COLUMN_WIDTH,
          };
        }),
    [columns, visibleColumnIds, columnLayout, columnFit]
  );

  const pageSizeChangedRef = useRef(false);
  const appliedSavedSizeRef = useRef(false);

  React.useEffect(() => {
    const savedPageSize = pageSizePreference.pageSize;
    if (!pageSizePreference.hasLoaded || pageSizeChangedRef.current || appliedSavedSizeRef.current || !isValidPageSizePreference(savedPageSize, pageSizeOptions)) return;
    appliedSavedSizeRef.current = true;
    if (onItemsPerPageChange && savedPageSize !== pageSize) {
      onItemsPerPageChange(savedPageSize);
      if (currentPage !== 1) onPageChange?.(1);
    } else if (!onItemsPerPageChange) {
      setPagination(prev => ({ ...prev, pageIndex: 0, pageSize: savedPageSize }));
    }
  }, [pageSizePreference.hasLoaded, pageSizePreference.pageSize, pageSizeOptions, onItemsPerPageChange, onPageChange, pageSize, currentPage]);

  // Keep internal pagination state synced with props
  const previousPageSizePropRef = useRef(pageSize);
  React.useEffect(() => {
    const pageSizePropChanged = previousPageSizePropRef.current !== pageSize;
    previousPageSizePropRef.current = pageSize;
    setPagination(prev => ({
      ...prev,
      pageIndex: ownsPage ? (pageSizePropChanged ? 0 : prev.pageIndex) : currentPage - 1,
      pageSize: callerHandlesPageSize || pageSizePropChanged ? pageSize : prev.pageSize
    }));
  }, [ownsPage, currentPage, pageSize, callerHandlesPageSize]);

  // A table that owns its page never stays past the last row, nor on a page of the previous filter.
  // No rows at all is usually a reload, so the page waits for them.
  const [appliedResetPageKey, setAppliedResetPageKey] = useState(resetPageKey);
  if (appliedResetPageKey !== resetPageKey) {
    setAppliedResetPageKey(resetPageKey);
    if (ownsPage) setPagination(prev => ({ ...prev, pageIndex: 0 }));
  } else if (ownsPage && totalItems === undefined && totalPages > 0 && pageIndex >= totalPages) {
    setPagination(prev => ({ ...prev, pageIndex: totalPages - 1 }));
  }

  // Manage sorting state - filter to only include columns that exist
  const [sorting, setSorting] = React.useState<SortingState>(() => {
    if (manualSorting && sortBy) {
      return [{
        id: sortBy,
        desc: sortDirection === 'desc'
      }];
    }
    if (initialSorting && initialSorting.length > 0) {
      // Filter to only include sorting for columns that exist
      return initialSorting.filter(sort =>
        visibleColumnIds.includes(sort.id)
      );
    }
    return [];
  });

  // Update sorting state when props change (for manual sorting)
  React.useEffect(() => {
    if (!manualSorting) return;
    if (sortBy) {
      setSorting([
        {
          id: sortBy,
          desc: sortDirection === 'desc'
        }
      ]);
    } else {
      // The caller went back to its own order.
      setSorting(prev => (prev.length > 0 ? [] : prev));
    }
  }, [manualSorting, sortBy, sortDirection]);

  React.useEffect(() => {
    if (!manualSorting) {
      // Always filter sorting to only include visible columns
      setSorting(prev => {
        const filteredSorting = prev.filter(sort => visibleColumnIds.includes(sort.id));
        // If current sorting became invalid, try to use initialSorting
        if (filteredSorting.length === 0 && initialSorting && initialSorting.length > 0) {
          return initialSorting.filter(sort => visibleColumnIds.includes(sort.id));
        }
        return filteredSorting;
      });
    }
  }, [initialSorting, manualSorting, visibleColumnIds]);

  // Filter sorting to only include columns that exist in visibleColumnIds
  // This prevents TanStack Table errors when columns are hidden due to responsive layout
  const validSorting = useMemo(
    () => sorting.filter(sort => visibleColumnIds.includes(sort.id)),
    [sorting, visibleColumnIds]
  );

  const table = useReactTable({
    data: safeData,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: manualSorting ? undefined : getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    pageCount: totalItemsExact ? totalPages : -1,
    enableSortingRemoval: false,
    manualSorting,
    state: {
      pagination: {
        pageIndex,
        pageSize: currentPageSize,
      },
      sorting: validSorting,
      columnSizing: effectiveColumnSizing,
      columnSizingInfo,
    },
    enableColumnResizing: true,
    columnResizeMode: compact ? 'onEnd' : 'onChange',
    onColumnSizingChange: handleColumnSizingChange,
    onColumnSizingInfoChange: handleColumnSizingInfoChange,
    onPaginationChange: setPagination,
    onSortingChange: (updater) => {
      if (manualSorting && onSortChange) {
        const newSorting = typeof updater === 'function' ? updater(sorting) : updater;
        if (newSorting.length > 0) {
          const { id, desc } = newSorting[0];
          onSortChange(id, desc ? 'desc' : 'asc');
        }
      } else {
        const newSorting = typeof updater === 'function' ? updater(sorting) : updater;
        setSorting(newSorting);
        if (ownsPage) setPagination(prev => ({ ...prev, pageIndex: 0 }));
        // Client-side sorting stays the table's; the callback only reports it
        // (e.g. so a saved list view can capture the sort).
        if (onSortChange && newSorting.length > 0) {
          const { id, desc } = newSorting[0];
          onSortChange(id, desc ? 'desc' : 'asc');
        }
      }
    },
    manualPagination: totalItems !== undefined,
    // Prevent react-table from auto-resetting page index when data changes
    // This is important for client-side pagination where data reference may change
    // but we want to maintain the current page position
    autoResetPageIndex: false,
    meta: {
      editableConfig: props.editableConfig,
    },
  });

  React.useEffect(() => {
    if (!onVisibleRowsChange) {
      return;
    }
    const visibleRows = table.getPaginationRowModel().rows.map(row => row.original as T);
    onVisibleRowsChange(visibleRows);
  }, [
    onVisibleRowsChange,
    table,
    pageIndex,
    currentPageSize,
    safeData,
    sorting,
    visibleColumnIds,
  ]);

  const handleRowClick = (e: React.MouseEvent, row: Row<T>) => {
    // Prevent row click when clicking on interactive elements like dropdowns, buttons, etc.
    const target = e.target as HTMLElement;
    if (
      target.closest('[role="menu"]') ||
      target.closest('[role="menuitem"]') ||
      target.closest('[data-radix-collection-item]') ||
      target.closest('button') ||
      target.closest('input') ||
      target.closest('a')
    ) {
      return;
    }
    if (onRowClick) {
      onRowClick(row.original);
    }
  };

  // Notify parent component of page changes only when the page actually changes
  const lastEmittedPageRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!onPageChange) {
      return;
    }

    const nextPage = pageIndex + 1;
    if (lastEmittedPageRef.current === nextPage) {
      return;
    }

    // Skip emitting on first run; parent already has the initial page data
    if (lastEmittedPageRef.current === null) {
      lastEmittedPageRef.current = nextPage;
      return;
    }

    lastEmittedPageRef.current = nextPage;
    onPageChange(nextPage);
  }, [pageIndex, onPageChange]);

  // Update reflection metadata with debouncing to prevent loops
  React.useEffect(() => {
    if (!updateMetadata) return;

    const timeoutId = setTimeout(() => {
      const paginationRowModel = table.getPaginationRowModel();
      const sortingState = table.getState().sorting;
      
      updateMetadata({
        pagination: {
          enabled: pagination,
          currentPage: pageIndex + 1,
          pageSize: currentPageSize,
          totalItems: totalItems ?? safeData.length,
          totalItemsExact,
          totalPages: totalItemsExact ? Math.ceil((totalItems ?? safeData.length) / currentPageSize) : -1
        },
        rowCount: safeData.length,
        visibleRows: paginationRowModel.rows.slice(0, 10).map((row): { id: string; values: Record<string, unknown> } => ({
          id: ('id' in row.original) ? (row.original as { id: string }).id : '',
          values: row.original as Record<string, unknown>
        })),
        sortedBy: sortingState[0] ? {
          column: sortingState[0].id,
          direction: sortingState[0].desc ? 'desc' : 'asc'
        } : undefined,
        columns: columnConfig
      });
    }, 100); // Debounce updates by 100ms

    return () => clearTimeout(timeoutId);
  }, [pageIndex, currentPageSize, safeData.length, totalItems, totalItemsExact, pagination, updateMetadata, columnConfig]);

  const tableWidth = table.getTotalSize();

  // The card follows a column edge while it is dragged.
  const frameEnd = isResizingColumn ? Math.min(room, Math.max(floor, tableWidth)) : cardWidth;
  useLayoutEffect(() => {
    if (room > 0) endCard(cardEnds ? frameEnd + surplus : Infinity);
  }, [endCard, room, cardEnds, frameEnd, surplus]);
  // How wide the card really is, once it has taken that width.
  useLayoutEffect(readCard, [readCard, cardWidth, cardEnds, isResizingColumn, pageIndex, currentPageSize, total, t]);

  return (
    // isolate: the layers inside the table never paint over a sticky bar of the page.
    <div
      className="datatable-container relative isolate overflow-hidden rounded-xl border border-[rgb(var(--color-border-200))] bg-[rgb(var(--color-card))] card-elevated"
      data-automation-id={id}
      ref={tableContainerRef}
    >
        <HiddenColumnsToggle
          id={`${id ?? generatedTableId}-columns-toggle`}
          hiddenCount={hiddenColumnCount}
          showAll={showAllColumns}
          onShowAllChange={setShowAllColumns}
          // While a column edge is dragged the table may end before its card does.
          style={{ right: Math.max(0, frameWidth - tableWidth) }}
        />
        <div style={compact ? { maxHeight: '65vh' } : undefined} className="overflow-x-auto supports-[not_selector(::-webkit-scrollbar)]:[scrollbar-color:rgb(var(--color-border-300))_transparent] supports-[not_selector(::-webkit-scrollbar)]:[scrollbar-width:thin] [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[rgb(var(--color-border-300)/0.65)] [&::-webkit-scrollbar-thumb:hover]:bg-[rgb(var(--color-border-400)/0.8)]">
          <table
            ref={tableRef}
            className="table-fixed border-collapse text-[13px]"
            style={{ width: tableWidth, minWidth: compact ? '100%' : undefined }}
          >
            <thead className={cn('bg-[rgb(var(--color-table-row-alt))]', compact && 'sticky top-0 z-10')}>
              {table.getHeaderGroups().map((headerGroup): React.JSX.Element => (
                <tr key={`headergroup_${headerGroup.id}`}>
                  {headerGroup.headers.map((header, headerIndex): React.JSX.Element => {
                    const columnId = header.column.columnDef.id || header.id;
                  const colDef = columnsById.get(columnId);
                  const isSortable = header.column.getCanSort();
                  const headerTitle = typeof colDef?.title === 'string' ? colDef.title : undefined;
                  // The last header cell makes room for the hidden-columns button.
                  const besideToggle = hasColumnsToggle && headerIndex === headerGroup.headers.length - 1;
                  const labelBesideToggle = besideToggle && header.getSize() >= MIN_LABELLED_HEADER_WIDTH;
                  return (
                    <th
                      aria-sort={isSortable ? header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : 'none' : undefined}
                      key={`header_${columnId}_${headerIndex}`}
                      id={id ? `${id}-header-${columnId}` : `header-${columnId}`}
                      data-column-id={columnId}
                      onClick={isSortable ? (event) => {
                        if (suppressNextHeaderSortClickRef.current) {
                          event.preventDefault();
                          event.stopPropagation();
                          suppressNextHeaderSortClickRef.current = false;
                          if (suppressHeaderSortClickTimeoutRef.current) {
                            clearTimeout(suppressHeaderSortClickTimeoutRef.current);
                            suppressHeaderSortClickTimeoutRef.current = null;
                          }
                          return;
                        }
                        header.column.getToggleSortingHandler()?.(event);
                      } : undefined}
                      className={cn(
                        'group relative h-8 whitespace-nowrap border-b border-r border-[rgb(var(--color-border-200)/0.7)] px-3 py-1.5 text-[12px] font-medium text-[rgb(var(--color-text-500))] transition-colors first:pl-4 last:border-r-0 last:pr-4',
                        isSortable && 'cursor-pointer hover:bg-[rgb(var(--color-border-200)/0.2)] hover:text-[rgb(var(--color-text-700))]',
                        colDef?.headerClassName?.includes('text-center')
                          ? 'text-center'
                          : colDef?.headerClassName?.includes('text-right')
                            ? 'text-right'
                            : 'text-left',
                        colDef?.headerClassName ?? '',
                        labelBesideToggle && 'last:pr-14'
                      )}
                      style={{ width: header.getSize() }}
                    >
                        {/* The header is a flex row, so text-align alone cannot
                            move it — it needs a matching justify. text-center was
                            handled and text-right was not, which left numeric
                            columns with right-aligned values under a
                            left-aligned label. */}
                        <div
                          className={cn(
                            'flex min-w-0 items-center gap-1.5',
                            // Zero intrinsic width: the label must not widen the column.
                            besideToggle && (labelBesideToggle ? 'w-0 min-w-full' : 'sr-only'),
                            colDef?.headerClassName?.includes('text-center') && 'justify-center',
                            colDef?.headerClassName?.includes('text-right') && 'justify-end'
                          )}
                        >
                          {isSortable && headerAction ? (
                            <button type="button" className="flex min-w-0 items-center gap-1 text-left" title={headerTitle}>
                              <span className="truncate">{flexRender(header.column.columnDef.header, header.getContext())}</span>
                              {header.column.getIsSorted()
                                ? <span aria-hidden className="text-primary-600">{header.column.getIsSorted() === 'asc' ? '↑' : '↓'}</span>
                                : <ArrowUpDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden />}
                            </button>
                          ) : (
                            <>
                              <OverflowTooltipSpan className="min-w-0 overflow-hidden text-ellipsis" text={headerTitle}>{flexRender(header.column.columnDef.header, header.getContext())}</OverflowTooltipSpan>
                              {isSortable && (
                                // The arrow's place is always kept, so sorting never changes what a header needs.
                                // Before a right-aligned label, which stays flush with its values.
                                <span
                                  className={cn(
                                    'w-2.5 shrink-0 text-[rgb(var(--color-text-400))]',
                                    colDef?.headerClassName?.includes('text-right') && 'order-first'
                                  )}
                                >
                                  {{
                                    asc: '↑',
                                    desc: '↓',
                                  }[header.column.getIsSorted() as string] ?? null}
                                </span>
                              )}
                            </>
                          )}
                          {headerAction?.(columnId)}
                        </div>
                        {header.column.getCanResize() && headerIndex < headerGroup.headers.length - 1 && (
                          <div
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={t('dataTable.resizeColumn', {
                              defaultValue: 'Resize {{column}} column',
                              column: typeof colDef?.title === 'string' ? colDef.title : columnId,
                            })}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                            }}
                            onMouseDown={(event) => {
                              event.stopPropagation();
                              suppressNextHeaderSortClick();
                              header.getResizeHandler(document)(event);
                            }}
                            onTouchStart={(event) => {
                              event.stopPropagation();
                              suppressNextHeaderSortClick();
                              header.getResizeHandler(document)(event);
                            }}
                            onDoubleClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              // Forget the dragged width and fit the column to the rows on screen.
                              header.column.resetSize();
                              remeasureColumn(header.column.id);
                            }}
                            className={cn(
                              'absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize touch-none select-none',
                              'after:absolute after:right-1 after:top-1 after:h-[calc(100%-0.5rem)] after:w-px after:rounded-full after:bg-transparent after:transition-colors',
                              'hover:after:bg-[rgb(var(--color-primary-400))] group-hover:after:bg-[rgb(var(--color-border-300)/0.9)]',
                              header.column.getIsResizing() && 'after:bg-[rgb(var(--color-primary-500))]'
                            )}
                          />
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-[rgb(var(--color-border-200)/0.7)] bg-[rgb(var(--color-card))]">
              {table.getPaginationRowModel().rows.map((row, rowIndex): React.JSX.Element => {
                // Use the id property if it exists in the data, otherwise use row.id
                const rowId = ('id' in row.original) ? (row.original as { id: string }).id : row.id;
                return (
                  <DataTableRow
                    key={`row_group_${rowId}`}
                    row={row}
                    rowData={row.original as T}
                    rowId={rowId}
                    rowIndex={rowIndex}
                    tableId={id}
                    columnsById={columnsById}
                    compact={compact}
                    hasUiState={hasUiState}
                    onRowClick={onRowClick}
                    handleRowClick={handleRowClick}
                    rowClassName={rowClassName}
                    rowProps={rowProps}
                    expandedRowRender={expandedRowRender}
                    tooltipHandlers={tooltipHandlers}
                    columnSizing={effectiveColumnSizing}
                    columnVisibility={columnVisibility}
                    columnOrder={columnOrder}
                    tableColumns={tableColumns}
                    actionColumnIds={actionColumnIds}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
        {activeTooltip && (
          <CellTooltip
            anchor={activeTooltip.anchor}
            text={activeTooltip.text}
            close={closeTooltip}
            cancelClose={cancelTooltipTimer}
            delayClose={delayCloseTooltip}
          />
        )}
        {pagination && (safeData.length > 0 || pageIndex > 0 || hasMorePages) && (pageIndex > 0 || hasMorePages || totalPages > 1 || offersPageSize) && (
          <div ref={pagingRef} className="border-t border-[rgb(var(--color-border-200)/0.7)]">
            <Pagination
              id={`${id || generatedTableId}-pagination`}
              currentPage={pageIndex + 1}
              totalItems={total}
              totalItemsExact={totalItemsExact}
              hasMorePages={hasMorePages}
              itemsPerPage={currentPageSize}
              onPageChange={(page) => {
                // Update internal state immediately for responsive UI
                // (the useEffect sync from currentPage prop has a 1-render delay)
                setPagination(prev => ({
                  ...prev,
                  pageIndex: page - 1,
                }));
                // Notify parent
                if (onPageChange) {
                  onPageChange(page);
                }
              }}
              onItemsPerPageChange={(nextSize) => {
                pageSizeChangedRef.current = true;
                if (supportsPageSizeChange) pageSizePreference.savePageSize(nextSize);
                setPagination(prev => ({ ...prev, pageIndex: 0, pageSize: nextSize }));
                onItemsPerPageChange?.(nextSize);
                if (currentPage !== 1) onPageChange?.(1);
              }}
              showItemsPerPage={supportsPageSizeChange && (!pageSizePreference.enabled || total > Math.max(10, Math.min(...pageSizeOptions.map(option => Number(option.value)))))}
              itemsPerPageOptions={pageSizeOptions}
              variant={offersPageSize ? "clients" : "compact"}
              className="px-4 py-3"
            />
          </div>
        )}
    </div>
  );
};
