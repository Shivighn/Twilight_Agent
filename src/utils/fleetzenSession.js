const axios = require('axios');
const config = require('../config');
const logger = require('./logger');

/**
 * Logged-in GET against the FleetZen backend (be.fleetzen.co.in).
 *
 * Since Terminal 44 got RBAC, every /terminal44/* route sits behind
 * CookieAuthGuard + PermissionsGuard: an anonymous request is refused (401),
 * which is why the IntrCity / Flix history reports and the today-occupancy
 * missed-buses lookup stopped working. This logs in with the automation
 * account (POST /auth/login -> Set-Cookie access_token) and sends that cookie.
 *
 * Credentials: FLEETZEN_EMAIL / FLEETZEN_PASSWORD, falling back to the
 * existing MG_FUEL_SAVINGS_EMAIL / MG_FUEL_SAVINGS_PASSWORD account.
 * The account needs Terminal 44 permissions: terminal44 + terminal44.history
 * (canRead) for the history reports, terminal44.daily_expectancy (canRead)
 * for missed-buses — or the Admin role.
 *
 * The session is cached in memory for 45 minutes (the cookie lasts ~1 hour);
 * a 401 triggers one fresh login and a retry.
 */
const SESSION_TTL_MS = 45 * 60 * 1000;
let session = null; // { cookieHeader, at }

function credentials() {
  const email = process.env.FLEETZEN_EMAIL || config.mgFuelSavings.credentials.email;
  const password = process.env.FLEETZEN_PASSWORD || config.mgFuelSavings.credentials.password;
  return { email, password };
}

async function login(baseUrl) {
  const { email, password } = credentials();
  if (!email || !password) {
    throw new Error('[FleetzenSession] FLEETZEN_EMAIL / FLEETZEN_PASSWORD (or MG_FUEL_SAVINGS_*) not set — cannot log in');
  }
  const url = `${baseUrl}/auth/login`;
  logger.info(`[FleetzenSession] Logging in as ${email} — POST ${url}`);
  const res = await axios.post(url, { email, password }, { validateStatus: () => true, timeout: 30000 });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`[FleetzenSession] Login failed — HTTP ${res.status} ${JSON.stringify(res.data)}`);
  }
  const setCookie = res.headers['set-cookie'] || [];
  if (!setCookie.length) throw new Error('[FleetzenSession] Login returned no Set-Cookie headers');
  session = { cookieHeader: setCookie.map((c) => c.split(';')[0]).join('; '), at: Date.now() };
  return session;
}

/** GET `url` as the logged-in automation user. Same options as axios.get. */
async function authedGet(url, options = {}) {
  const baseUrl = new URL(url).origin;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!session || Date.now() - session.at > SESSION_TTL_MS || attempt === 1) await login(baseUrl);
    try {
      return await axios.get(url, { ...options, headers: { ...(options.headers || {}), Cookie: session.cookieHeader } });
    } catch (err) {
      if (attempt === 0 && err.response && err.response.status === 401) {
        logger.warn('[FleetzenSession] 401 — session expired, logging in again');
        session = null;
        continue;
      }
      if (err.response && err.response.status === 403) {
        err.message = `${err.message} — the automation account lacks the Terminal 44 permission for ${new URL(url).pathname} (${JSON.stringify(err.response.data)})`;
      }
      throw err;
    }
  }
}

module.exports = { authedGet };
