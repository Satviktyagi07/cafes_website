import { config } from './config.js';
import { migrate, pool } from './db.js';
import { bootstrapAdmin } from './auth.js';
import { createApp } from './app.js';
import { missingBusinessDetails } from './pages.js';

await migrate();
await bootstrapAdmin();
if (!config.mail) console.warn('Email is not set up: set BREVO_API_KEY and MAIL_FROM.');
if (!config.razorpay) console.warn('Online payment is not set up: set the three RAZORPAY variables.');
if (missingBusinessDetails.length) console.warn(`views/business.json still needs: ${missingBusinessDetails.join(', ')}.`);

const server = createApp().listen(config.port, (err) => {
  if (err) throw err;
  console.log(`Meera's Bistro is running on port ${config.port}`);
});
process.on('SIGTERM', () => server.close(() => pool.end()));
