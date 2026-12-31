/**
 * Codec from the legacy `ITicketListFilters` keys to a predicate group over the ticket query schema.
 * The legacy keys stay as the wire format of URLs, the toolbar and old stored views; new dimensions
 * are predicates only (`filters.where`). `buildTicketListBaseQuery` compiles this group (plus
 * `filters.where`) and contains no hand-written filter SQL of its own.
 */
import type { PredicateClause, PredicateGroup } from '@alga-psa/predicates';
import { TICKET_ASSIGNEE_ME, type ITicketListFilters } from '@alga-psa/types';
import { shouldApplyOpenOnlyStatusFilter, parseTicketStatusFilterValue } from './ticketStatusFilter';

export interface TicketFilterCodecContext {
  /** Current instant (ISO). Injected so tests can pin the clock. */
  nowIso: string;
  /** IANA zone for the "today" due-date preset. */
  timeZone: string;
  /** The caller's authenticated user id. Resolves the assignee "Me" sentinel and the `assignedToMe` scope. */
  userId: string;
  /**
   * True when the caller holds `project:read`. Only the task-link "involves me" scope (`assignedToMe`) is
   * bypassed by it; the assignee "Me" (`TICKET_ASSIGNEE_ME`) is never bypassed.
   */
  assignedToMeBypass: boolean;
  /** Ticket tag definition ids by tag text, for the legacy `tags` key. Unknown texts are absent. */
  ticketTagIdsByText: Record<string, string>;
}

const clause = (path: string, operator: PredicateClause['operator'], value?: PredicateClause['value']): PredicateClause =>
  value === undefined ? { path, operator } : { path, operator, value };

const or = (clauses: PredicateGroup['clauses']): PredicateGroup => ({ join: 'or', clauses });

const zonedPartsFormatters = new Map<string, Intl.DateTimeFormat>();

function getZonedParts(ms: number, timeZone: string) {
  let formatter = zonedPartsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    if (zonedPartsFormatters.size >= 64) {
      zonedPartsFormatters.delete(zonedPartsFormatters.keys().next().value!);
    }
    zonedPartsFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(new Date(ms));
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (const part of parts) {
    const num = Number(part.value);
    if (part.type === 'year') year = num;
    else if (part.type === 'month') month = num;
    else if (part.type === 'day') day = num;
    else if (part.type === 'hour') hour = num === 24 ? 0 : num;
    else if (part.type === 'minute') minute = num;
    else if (part.type === 'second') second = num;
  }
  return { year, month, day, hour, minute, second };
}

function zonedMidnightUtcMs(year: number, month: number, day: number, timeZone: string): number {
  const guess = Date.UTC(year, month - 1, day, 0, 0, 0);
  const p1 = getZonedParts(guess, timeZone);
  const offset1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second) - guess;
  let candidate = guess - offset1;
  const p2 = getZonedParts(candidate, timeZone);
  const offset2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second) - candidate;
  if (offset2 !== offset1) {
    candidate = guess - offset2;
  }
  return candidate;
}

function formatIsoInstant(ms: number): string {
  return new Date(ms).toISOString().replace(/\.000Z$/, 'Z');
}

/** Resolves the `today` preset into [start, end) for the zone. */
export function todayRange(nowIso: string, timeZone: string): { startIso: string; endIso: string } {
  const nowMs = Date.parse(nowIso);
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    const d = new Date(nowMs);
    const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return {
      startIso: formatIsoInstant(startMs),
      endIso: formatIsoInstant(startMs + 86_400_000),
    };
  }
  const { year, month, day } = getZonedParts(nowMs, timeZone);
  const startMs = zonedMidnightUtcMs(year, month, day, timeZone);
  const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
  const endMs = zonedMidnightUtcMs(
    nextDay.getUTCFullYear(),
    nextDay.getUTCMonth() + 1,
    nextDay.getUTCDate(),
    timeZone,
  );
  return { startIso: formatIsoInstant(startMs), endIso: formatIsoInstant(endMs) };
}

export function ticketFiltersToPredicates(
  filters: ITicketListFilters,
  context: TicketFilterCodecContext,
): PredicateGroup {
  const all: PredicateGroup['clauses'] = [];

  if (filters.bundleView === 'bundled') {
    all.push(clause('master_ticket_id', 'is_empty'));
  }

  // Board include. The multi-select wins over the legacy single id; an explicit selection takes
  // precedence over the active/inactive restriction.
  const includeBoardIds = filters.boardIds?.length ? filters.boardIds : filters.boardId ? [filters.boardId] : [];
  if (includeBoardIds.length > 0) {
    const real = includeBoardIds.filter((id) => id !== 'no-board');
    const parts: PredicateGroup['clauses'] = [];
    if (includeBoardIds.includes('no-board')) parts.push(clause('board_id', 'is_empty'));
    if (real.length > 0) parts.push(clause('board_id', 'in', real));
    all.push(parts.length === 1 ? parts[0] : or(parts));
  } else if (filters.boardFilterState !== 'all') {
    all.push(clause('board_inactive', 'equals', filters.boardFilterState === 'inactive'));
  }

  const excludeBoardIds = filters.excludeBoardIds ?? [];
  if (excludeBoardIds.includes('no-board')) all.push(clause('board_id', 'is_not_empty'));
  const excludeRealBoards = excludeBoardIds.filter((id) => id !== 'no-board');
  if (excludeRealBoards.length > 0) all.push(clause('board_id', 'not_in', excludeRealBoards));

  // Status. Bare "closed"/"all" sentinels never restricted the list; that is kept.
  const parsedStatus = parseTicketStatusFilterValue(filters.statusId);
  if (shouldApplyOpenOnlyStatusFilter(filters.statusId, filters.showOpenOnly)) {
    all.push(clause('status_closed', 'equals', false));
  } else if (parsedStatus.kind === 'name') {
    all.push(clause('status_name', 'equals', parsedStatus.statusName));
  } else if (parsedStatus.kind === 'id') {
    all.push(clause('status_id', 'equals', parsedStatus.statusId));
  }

  if (filters.priorityId && filters.priorityId !== 'all') {
    all.push(clause('priority_id', 'equals', filters.priorityId));
  }

  // Category include/exclude: a ticket "has" a category through category_id or subcategory_id.
  const includeCategoryIds = filters.categoryIds?.length
    ? filters.categoryIds
    : filters.categoryId && filters.categoryId !== 'all'
      ? [filters.categoryId]
      : [];
  const includeNoCategory = includeCategoryIds.includes('no-category');
  const includeRealCategories = includeCategoryIds.filter((id) => id !== 'no-category' && id !== 'all');
  if (includeNoCategory || includeRealCategories.length > 0) {
    const parts: PredicateGroup['clauses'] = [];
    if (includeNoCategory) parts.push(clause('category_id', 'is_empty'));
    if (includeRealCategories.length > 0) parts.push(clause('category', 'in', includeRealCategories));
    all.push(parts.length === 1 ? parts[0] : or(parts));
  }
  const excludeCategoryIds = filters.excludeCategoryIds ?? [];
  if (excludeCategoryIds.includes('no-category')) all.push(clause('category_id', 'is_not_empty'));
  const excludeRealCategories = excludeCategoryIds.filter((id) => id !== 'no-category' && id !== 'all');
  if (excludeRealCategories.length > 0) all.push(clause('category', 'not_in', excludeRealCategories));

  // Legacy single client. An explicit `client.id` in/not_in row in `where` wins (as boardIds wins
  // over boardId), matching the v2->v3 view migration.
  const whereHasClientRow = (filters.where?.clauses ?? []).some(
    (node) => !('clauses' in node) && node.path === 'client.id' && (node.operator === 'in' || node.operator === 'not_in'),
  );
  if (filters.clientId && !whereHasClientRow) all.push(clause('client.id', 'equals', filters.clientId));
  if (filters.contactId) all.push(clause('contact.id', 'equals', filters.contactId));

  // Legacy ticket tags are tag text; the model keys on the definition id. Unknown text matches nothing.
  if (filters.tags && filters.tags.length > 0) {
    const ids = filters.tags
      .map((text) => context.ticketTagIdsByText[text])
      .filter((id): id is string => typeof id === 'string');
    all.push(clause('tags', 'in', Array.from(new Set(ids))));
  }

  // Assignee / team / unassigned are one OR group.
  const assigneeParts: PredicateGroup['clauses'] = [];
  if (filters.assignedToIds?.length) {
    // "Me" is resolved here, and only here, to the viewing user (assigned_to only; not involves_user).
    const assigneeIds = Array.from(
      new Set(filters.assignedToIds.map((id) => (id === TICKET_ASSIGNEE_ME ? context.userId : id))),
    );
    assigneeParts.push(clause('assigned_to', 'in', assigneeIds));
  }
  if (filters.assignedTeamIds?.length) assigneeParts.push(clause('assigned_team_id', 'in', filters.assignedTeamIds));
  if (filters.includeUnassigned) assigneeParts.push(clause('assigned_to', 'is_empty'));
  if (assigneeParts.length > 0) {
    all.push(assigneeParts.length === 1 ? assigneeParts[0] : or(assigneeParts));
  }

  // Task-link "involves me" scope: assignee, additional agent or member of the assigned team; skipped for
  // callers with `project:read`. This is NOT the assignee filter's "Me" (handled above via assignedToIds).
  // LEVERAGE: friction ticket-involves-me-scope — a visibility scope is carried as a list filter key
  if (filters.assignedToMe && !context.assignedToMeBypass) {
    all.push(clause('involves_user', 'equals', context.userId));
  }

  if (filters.dueDateFilter && filters.dueDateFilter !== 'all') {
    const nowMs = Date.parse(context.nowIso);
    switch (filters.dueDateFilter) {
      case 'overdue':
        all.push(clause('due_date', 'lt', context.nowIso));
        break;
      case 'upcoming':
        all.push(clause('due_date', 'gte', context.nowIso));
        all.push(clause('due_date', 'lte', formatIsoInstant(nowMs + 7 * 86_400_000)));
        break;
      case 'today': {
        const { startIso, endIso } = todayRange(context.nowIso, context.timeZone);
        all.push(clause('due_date', 'gte', startIso));
        all.push(clause('due_date', 'lt', endIso));
        break;
      }
      case 'no_due_date':
        all.push(clause('due_date', 'is_empty'));
        break;
      case 'before':
        if (filters.dueDateTo) all.push(clause('due_date', 'lt', filters.dueDateTo));
        break;
      case 'after':
        if (filters.dueDateFrom) all.push(clause('due_date', 'gt', filters.dueDateFrom));
        break;
      case 'custom':
        if (filters.dueDateFrom) all.push(clause('due_date', 'gte', filters.dueDateFrom));
        if (filters.dueDateTo) all.push(clause('due_date', 'lte', filters.dueDateTo));
        break;
    }
  }

  if (filters.responseState && filters.responseState !== 'all') {
    all.push(
      filters.responseState === 'none'
        ? clause('response_state', 'is_empty')
        : clause('response_state', 'equals', filters.responseState),
    );
  }

  switch (filters.slaStatusFilter) {
    case 'has_sla':
      all.push(clause('sla_policy_id', 'is_not_empty'));
      break;
    case 'no_sla':
      all.push(clause('sla_policy_id', 'is_empty'));
      break;
    case 'on_track':
    case 'breached':
    case 'paused':
      all.push(clause('sla_state', 'equals', filters.slaStatusFilter));
      break;
  }

  return { join: 'and', clauses: all };
}
