const { ensureConcurrentIndex } = require('./utils/ensureConcurrentIndex.cjs');

exports.config = { transaction: false };

exports.up = async function (knex) {
  await ensureConcurrentIndex(knex, 'jobs_activity_idx', `
    CREATE INDEX CONCURRENTLY IF NOT EXISTS jobs_activity_idx
    ON jobs (tenant, status, updated_at)
    WHERE status IN ('active', 'queued', 'failed')
  `);
};

exports.down = async function (knex) {
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS jobs_activity_idx');
};
