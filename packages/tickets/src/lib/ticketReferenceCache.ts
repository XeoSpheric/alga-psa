import type { Knex } from 'knex';
import { tenantDb } from '@alga-psa/db';

const entries = new Map<string, { version: string; expires: number; value: unknown }>();
const tables = {
  filters: ['boards', 'categories', 'itil_category_remap', 'priorities', 'statuses'],
  display: ['tenant_settings'],
};

// Opt-in for a standalone Postgres database. Check visible row versions in one
// round trip, including writes by other processes. A new tuple changes xmin
// or ctid. Never reuse a permission check, user list or tag mapping.
export async function ticketReferenceData<T>(
  db: Knex,
  tenant: string,
  kind: keyof typeof tables,
  boardIds: readonly string[] | null,
  load: () => Promise<T>,
): Promise<T> {
  if (process.env.ALGA_TICKET_REFERENCE_CACHE !== 'true') return load();

  const key = JSON.stringify([tenant, kind, boardIds === null ? null : [...boardIds].sort()]);
  const scoped = tenantDb(db, tenant);
  const [versions] = await db.select(
    tables[kind].map((table) =>
      scoped
        .table(table)
        .select(db.raw("count(*)::text || ':' || COALESCE(bit_xor(hashtext(xmin::text || ':' || ctid::text)), 0)::text"))
        .as(table),
    ),
  );
  const version = JSON.stringify(versions);
  const hit = entries.get(key);
  if (hit && hit.expires > Date.now() && hit.version === version) {
    return structuredClone(hit.value) as T;
  }

  const value = await load();
  entries.delete(key);
  // Limit both the number and serialized size of retained results.
  if (Buffer.byteLength(key + version) + Buffer.byteLength(JSON.stringify(value)) <= 256 * 1024) {
    if (entries.size >= 64) entries.delete(entries.keys().next().value!);
    const ttl = kind === 'display' ? 600_000 : 300_000;
    entries.set(key, { version, expires: Date.now() + ttl, value: structuredClone(value) });
  }
  return value;
}
