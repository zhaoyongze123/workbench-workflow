import { defineConfig } from 'drizzle-kit';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgres://workflow:workflow@127.0.0.1:5432/workbench_workflow';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/common/database/schema.ts',
  out: './drizzle',
  dbCredentials: { url: databaseUrl },
});
