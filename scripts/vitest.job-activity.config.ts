import { defineConfig } from 'vitest/config';
import jobs from '../packages/jobs/vitest.config';

export default defineConfig({
  ...jobs,
  test: {
    ...jobs.test,
    env: {
      BENCHMARK_JOB_ACTIVITY: '1',
    },
    include: ['packages/jobs/src/actions/jobMonitoringRetiredTrackers.db.test.ts'],
    exclude: ['**/node_modules/**'],
  },
});
