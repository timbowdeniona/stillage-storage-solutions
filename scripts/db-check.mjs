// Neon end-to-end check: pooled DATABASE_URL (runtime path) write/read/delete.
// Usage: node --env-file=.env.local scripts/db-check.mjs
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await pool.query("DELETE FROM users WHERE email = 'neon-e2e@example.test'");
  const ins = await pool.query(
    "INSERT INTO users (email, name, role) VALUES ('neon-e2e@example.test', 'e2e', 'customer') RETURNING id"
  );
  const id = ins.rows[0].id;
  const sel = await pool.query('SELECT email FROM users WHERE id = $1', [id]);
  console.log('roundtrip:', sel.rows[0].email);
  await pool.query('DELETE FROM users WHERE id = $1', [id]);
  console.log('cleaned up');
} finally {
  await pool.end();
}
