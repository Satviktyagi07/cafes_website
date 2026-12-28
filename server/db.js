import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

pg.types.setTypeParser(20, Number); // bigint ids and counts
pg.types.setTypeParser(1700, Number); // numeric: the tax rate

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('error', (err) => console.error('Idle database connection failed:', err.message));

export const query = (text, values) => pool.query(text, values).then((r) => r.rows);
export const one = async (text, values) => (await query(text, values))[0];

/** Runs fn in a transaction. The client it gets has the same query and one helpers. */
export async function transaction(fn) {
  const client = await pool.connect();
  const db = {
    query: (text, values) => client.query(text, values).then((r) => r.rows),
    one: (text, values) => client.query(text, values).then((r) => r.rows[0]),
  };
  try {
    await client.query('begin');
    const result = await fn(db);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Applies new migration files in order, then loads the menu into an empty database. */
export async function migrate() {
  await transaction(async (db) => {
    await db.query('select pg_advisory_xact_lock(58)');
    await db.query('create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await db.query('select name from migrations')).map((r) => r.name));
    const dir = new URL('./migrations/', import.meta.url);
    for (const name of (await readdir(dir)).sort()) {
      if (done.has(name)) continue;
      await db.query(await readFile(new URL(name, dir), 'utf8'));
      await db.query('insert into migrations (name) values ($1)', [name]);
    }
    if (await db.one('select 1 from categories limit 1')) return;
    const menu = JSON.parse(await readFile(new URL('./menu-seed.json', import.meta.url), 'utf8'));
    for (const [position, c] of menu.entries()) {
      const { id } = await db.one('insert into categories (slug, title, position) values ($1, $2, $3) returning id', [c.slug, c.title, position]);
      await db.query(
        `insert into products (category_id, group_name, slug, name, description, diet, price)
         select $1, p."group", p.slug, p.name, p.description, p.diet, p.price * 100
         from json_to_recordset($2) as p("group" text, slug text, name text, description text, diet text, price int)`,
        [id, JSON.stringify(c.products)],
      );
    }
  });
}
