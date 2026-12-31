const { ensureConcurrentIndex } = require('./utils/ensureConcurrentIndex.cjs');

exports.config = { transaction: false };

// Hot-path indexes for ticket list default sort (entered_at DESC, ticket_id DESC)
// and per-board status/health aggregations (getBoardListStats + board-scoped lists).
exports.up = async function (knex) {
  await ensureConcurrentIndex(knex, 'tickets_tenant_entered_at_idx', `
    CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_tenant_entered_at_idx
    ON tickets (tenant, entered_at DESC, ticket_id DESC)
  `);
  await ensureConcurrentIndex(knex, 'tickets_tenant_board_status_idx', `
    CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_tenant_board_status_idx
    ON tickets (tenant, board_id, status_id)
    WHERE board_id IS NOT NULL
  `);
};

exports.down = async function (knex) {
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS tickets_tenant_board_status_idx');
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS tickets_tenant_entered_at_idx');
};
