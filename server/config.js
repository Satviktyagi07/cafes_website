const env = process.env;
export const production = env.NODE_ENV === 'production';

const required = (name) => {
  if (!env[name]) throw new Error(`${name} is not set. See .env.example.`);
  return env[name];
};

export const config = {
  databaseUrl: required('DATABASE_URL'),
  siteUrl: required('SITE_URL').replace(/\/$/, ''),
  appSecret: required('APP_SECRET'),
  port: Number(env.PORT || 3000),
  clientIpHeader: env.CLIENT_IP_HEADER,
  admin: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },
  alertEmail: env.ORDER_ALERT_EMAIL || env.ADMIN_EMAIL,
  mail: env.BREVO_API_KEY && env.MAIL_FROM ? { key: env.BREVO_API_KEY, from: env.MAIL_FROM } : null,
  razorpay: env.RAZORPAY_KEY_ID
    ? { keyId: env.RAZORPAY_KEY_ID, keySecret: required('RAZORPAY_KEY_SECRET'), webhookSecret: required('RAZORPAY_WEBHOOK_SECRET') }
    : null,
};

if (config.appSecret.length < 32) throw new Error('APP_SECRET must be at least 32 characters.');
if (production && !config.siteUrl.startsWith('https://')) throw new Error('SITE_URL must start with https:// in production.');
if (config.razorpay && !config.razorpay.keyId.startsWith('rzp_test_') && env.RAZORPAY_LIVE !== 'true') {
  throw new Error('This is a live Razorpay key. Use a test key, or set RAZORPAY_LIVE=true once test payments have passed.');
}
