import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(__dirname, '../drizzle');
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  'postgres://workflow:workflow@127.0.0.1:5432/workbench_workflow';

/**
 * 兼容从早期手工 SQL 或临时 schema_migrations 表升级到官方 Drizzle migrator：
 * 若业务表或 schema_migrations 已记录早期迁移而 drizzle.__drizzle_migrations 缺少对应记录，
 * 则补齐官方迁移基线表记录，随后统一交由 drizzle-orm/postgres-js/migrator 执行剩余迁移。
 */
async function syncLegacyBaselineIfNeeded(sql) {
  const [{ workflowsTbl }] = await sql`
    SELECT to_regclass('public.workflows') AS "workflowsTbl"
  `;
  if (!workflowsTbl) return;

  const [{ legacyTbl }] = await sql`
    SELECT to_regclass('public.schema_migrations') AS "legacyTbl"
  `;
  const appliedFiles = new Set();
  if (legacyTbl) {
    const rows = await sql`SELECT filename FROM public."schema_migrations"`;
    for (const row of rows) {
      appliedFiles.add(String(row.filename));
    }
  } else {
    for (const tag of [
      '0000_init.sql',
      '0001_a_plus_batch2.sql',
      '0002_product_capabilities.sql',
      '0003_drop_workflow_shares.sql',
      '0004_performance_indexes.sql',
    ]) {
      appliedFiles.add(tag);
    }
  }

  const journalRaw = await fs.readFile(
    path.join(drizzleDir, 'meta/_journal.json'),
    'utf8',
  );
  const journal = JSON.parse(journalRaw);
  await sql`CREATE SCHEMA IF NOT EXISTS drizzle`;
  await sql`
    CREATE TABLE IF NOT EXISTS drizzle."__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `;

  const existingRows = await sql`
    SELECT created_at::text AS "createdAt" FROM drizzle."__drizzle_migrations"
  `;
  const existingWhen = new Set(existingRows.map((row) => row.createdAt));

  for (const entry of journal.entries) {
    const filename = `${entry.tag}.sql`;
    if (!appliedFiles.has(filename)) continue;
    if (existingWhen.has(String(entry.when))) continue;
    const content = await fs.readFile(path.join(drizzleDir, filename), 'utf8');
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    await sql`
      INSERT INTO drizzle."__drizzle_migrations" (hash, created_at)
      VALUES (${hash}, ${entry.when})
    `;
  }
}

async function main() {
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 15 });
  try {
    await syncLegacyBaselineIfNeeded(sql);
    const db = drizzle(sql);
    await migrate(db, { migrationsFolder: drizzleDir });
    console.log('[db:migrate] official drizzle migrator completed');
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('[db:migrate] failed:', error);
  process.exit(1);
});
