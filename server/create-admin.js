// npm run admin -- owner@example.com
// Creates an administrator, or resets the password of one. The password is asked for, not passed on the command line.
import readline from 'node:readline/promises';
import { migrate, pool } from './db.js';
import { createAdmin } from './auth.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const email = process.argv[2] ?? (await rl.question('Email: '));
const password = await rl.question('Password, at least 12 characters (it shows as you type): ');
rl.close();
try {
  await migrate();
  await createAdmin(email, password);
  console.log(`${email} can now log in at /admin.`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
await pool.end();
