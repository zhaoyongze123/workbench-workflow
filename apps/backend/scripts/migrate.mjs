import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(__dirname, '../drizzle');
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  'postgres://workflow:workflow@127.0.0.1:5432/workbench_workflow';

async function main() {
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 15 });
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS "schema_migrations" (
        "filename" varchar(255) PRIMARY KEY NOT NULL,
        "applied_at" timestamptz DEFAULT now() NOT NULL
      )
    `;

    const files = (await fs.readdir(drizzleDir))
      .filter((name) => name.endsWith('.sql'))
      .sort();

    const appliedRows = await sql`SELECT "filename" FROM "schema_migrations"`;
    const applied = new Set(appliedRows.map((r) => r.filename));

    // 兼容存量手工初始化过的数据库：若 workflows 表已存在且尚无迁移记录，将早期 0000~0004 标记为基线
    if (applied.size === 0) {
      const [{ tbl }] = await sql`SELECT to_regclass('public.workflows') AS tbl`;
      if (tbl) {
        for (const f of files) {
          if (f <= '0004_') {
            await sql`
              INSERT INTO "schema_migrations" ("filename")
              VALUES (${f})
              ON CONFLICT ("filename") DO NOTHING
            `;
            applied.add(f);
          }
        }
      }
    }

    for (const filename of files) {
      if (applied.has(filename)) continue;
      const content = await fs.readFile(path.join(drizzleDir, filename), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(content);
        await tx`
          INSERT INTO "schema_migrations" ("filename")
          VALUES (${filename})
        `;
      });
      console.log(`[db:migrate] applied ${filename}`);
    }

    console.log(`[db:migrate] up to date (${files.length} migrations tracked)`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error('[db:migrate] failed:', error);
  process.exit(1);
});
