require('dotenv').config();

function requireEnv(key) {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

const config = {
  whatsapp: {
    monitoredChats: requireEnv('WA_MONITORED_CHATS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  agentService: {
    url: process.env.AGENT_SERVICE_URL || 'http://localhost:8000',
    timeoutMs: parseInt(process.env.AGENT_SERVICE_TIMEOUT_MS || '120000', 10),
  },
  storage: {
    dir: process.env.STORAGE_DIR || './storage',
    retentionDays: parseInt(process.env.STORAGE_RETENTION_DAYS || '3', 10),
  },
  logging: {
    level: process.env.LOG_LEVEL || 'info',
    dir: process.env.LOG_DIR || './logs',
  },
  // Not required via requireEnv(): missing/blank here must not crash the
  // whole gateway (WhatsApp inbound + petty-cash pipeline) — only the
  // fleet-issue feature depends on it, and it checks for itself at run time.
  supabase: {
    url: process.env.SUPABASE_URL || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  },
  // Fleet Issue Auto-Assignment & WhatsApp Escalation Agent — see
  // "inspection tagging agent.txt" (repo root) for the spec this implements.
  // Off by default: a bad/incomplete config here must never start sending
  // real WhatsApp messages until someone deliberately turns it on.
  fleetIssues: {
    enabled: (process.env.FLEET_ISSUE_AGENT_ENABLED || 'false').toLowerCase() === 'true',
    timezone: process.env.AGENT_TIMEZONE || 'Asia/Kolkata',
    runTime: process.env.AGENT_RUN_TIME || '10:00', // HH:mm, interpreted in `timezone`
    tripLookbackDays: parseInt(process.env.TRIP_LOOKBACK_DAYS || '10', 10),
    fmEscalationDays: parseInt(process.env.FM_ESCALATION_DAYS || '2', 10),
    seniorEscalationDays: parseInt(process.env.SENIOR_ESCALATION_DAYS || '5', 10),
    // Which issues.status values are eligible for processing at all.
    openStatuses: (process.env.FLEET_ISSUE_OPEN_STATUSES || 'Open,In_Progress,Reopened')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    fleetManagers: {
      anudeep: process.env.ANUDEEP_FM_ID || '',
      venky: process.env.VENKY_FM_ID || '',
    },
    // Plain display names for now — NOT Baileys mention JIDs. Swap these for
    // real WhatsApp IDs later and wire them into messageBuilder.js's
    // `mentions` array; until then messages just print the name as text.
    escalationContacts: {
      uday: process.env.UDAY_WHATSAPP_ID || 'Uday',
      siva: process.env.SIVA_WHATSAPP_ID || 'Siva',
      anil: process.env.ANIL_WHATSAPP_ID || 'Anil',
    },
    // Target chat JID for FM-assignment + escalation messages. Blank = agent
    // logs a warning and skips sending (never guesses a chat to post into).
    whatsappGroupId: process.env.WHATSAPP_GROUP_ID || '',
  },
  // Terminal 44 daily history report — posts yesterday's departed-vehicle
  // history (Terminal 44 API) as a CSV to WhatsApp every night.
  // Off by default, same safety rule as fleetIssues above: a bad/incomplete
  // config here must never start sending real WhatsApp messages until
  // someone deliberately turns it on.
  terminal44: {
    enabled: (process.env.TERMINAL44_REPORT_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.TERMINAL44_RUN_TIME || '02:00', // HH:mm, interpreted in `timezone`
    apiBaseUrl: process.env.TERMINAL44_API_BASE_URL || 'https://be.fleetzen.co.in',
    // Target WhatsApp group for the CSV document. Blank = agent logs a
    // warning and skips sending (never guesses a chat to post into).
    whatsappGroupId: process.env.TERMINAL44_WHATSAPP_GROUP_ID || 'Agent Testing group',
    // Same report, filtered to the Flix operator instead of IntrCity, sent
    // to its own group with a snapshot image of the CSV. Own enable flag so
    // it can be switched on/off independently. Off by default.
    flix: {
      enabled: (process.env.TERMINAL44_FLIX_ENABLED || 'false').toLowerCase() === 'true',
      runTime: process.env.TERMINAL44_FLIX_RUN_TIME || '02:35', // HH:mm, interpreted in `timezone`
      whatsappGroupId: process.env.TERMINAL44_FLIX_WHATSAPP_GROUP_ID || 'Agent Testing group',
    },
  },
  // MG Fuel Savings daily status post. Off by default, same safety rule as
  // fleetIssues/terminal44 above.
  mgFuelSavings: {
    enabled: (process.env.MG_FUEL_SAVINGS_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.MG_FUEL_SAVINGS_RUN_TIME || '10:00', // HH:mm, interpreted in `timezone`
    // Only actually sends if the 10 AM run found >=1 anomaly (see
    // mgFuelSavings/index.js runAfternoon / morningResultStore.js).
    afternoonRunTime: process.env.MG_FUEL_SAVINGS_AFTERNOON_RUN_TIME || '16:00',
    apiBaseUrl: process.env.MG_FUEL_SAVINGS_API_BASE_URL || 'https://be.fleetzen.co.in',
    // Dedicated automation account for be.fleetzen.co.in — never hardcoded;
    // real values live only in .env (gitignored).
    credentials: {
      email: process.env.MG_FUEL_SAVINGS_EMAIL || '',
      password: process.env.MG_FUEL_SAVINGS_PASSWORD || '',
    },
    // Target WhatsApp group for the daily status message. Blank = agent
    // logs a warning and skips sending (never guesses a chat to post into).
    whatsappGroupId: process.env.MG_FUEL_SAVINGS_WHATSAPP_GROUP_ID || 'Agent Testing group',
    // Real phone numbers (country code + number, no "+", spaces or dashes)
    // — messageBuilder.js turns these into real WhatsApp @mentions on both
    // messages. Anil/Uday reuse the same contacts already configured for
    // fleetIssues (ANIL_WHATSAPP_ID / UDAY_WHATSAPP_ID) — same people, no
    // need for duplicate vars.
    contacts: {
      anil: process.env.ANIL_WHATSAPP_ID || 'Anil',
      uday: process.env.UDAY_WHATSAPP_ID || 'Uday',
      siva: process.env.SIVA_WHATSAPP_ID || 'Siva',
      balaji: process.env.BALAJI_WHATSAPP_ID || 'Balaji',
      likhith: process.env.LIKHITH_WHATSAPP_ID || 'Likhith',
    },
  },
  // Weekly investor-investments report — calls a wrapping SQL function
  // (public.weekly_investor_report(), applied directly in the
  // InvestorProject Supabase — see migration "weekly_investor_report_fn")
  // that runs the exact query as given, via RPC. Different Supabase
  // project from `supabase` above, hence its own URL/key.
  investorReport: {
    enabled: (process.env.INVESTOR_REPORT_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.INVESTOR_REPORT_RUN_TIME || '14:00', // HH:mm Monday, interpreted in `timezone`
    supabaseUrl: process.env.INVESTOR_SUPABASE_URL || '',
    supabaseServiceRoleKey: process.env.INVESTOR_SUPABASE_SERVICE_ROLE_KEY || '',
    whatsappGroupId: process.env.INVESTOR_REPORT_WHATSAPP_GROUP_ID || 'Agent Testing group',
  },
  // T44 daily sales post — Petpooja billing dashboard has no API-key auth
  // for this account, so this reuses a real logged-in browser session
  // cookie (OTP login, no password available) pasted into PETPOOJA_COOKIE.
  // No way to auto-refresh it — re-paste when it expires.
  t44Sales: {
    enabled: (process.env.T44_SALES_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.T44_SALES_RUN_TIME || '09:00', // HH:mm, interpreted in `timezone`
    cookie: process.env.PETPOOJA_COOKIE || '',
    restaurantIds: process.env.PETPOOJA_RESTAURANT_IDS || '457540,462523',
    whatsappGroupId: process.env.T44_SALES_WHATSAPP_GROUP_ID || 'Agent Testing group',
  },
  // T44 bus-bay report — calls a wrapping SQL function
  // (public.t44_bus_bay_report(p_from, p_to)) via RPC on the SAME FleetZen
  // Supabase project as `supabase` above (that's where terminal_* live) —
  // reuses supabase.url/serviceRoleKey directly, no separate credentials.
  t44Buses: {
    enabled: (process.env.T44_BUSES_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.T44_BUSES_RUN_TIME || '05:00', // HH:mm, interpreted in `timezone`
    whatsappGroupId: process.env.T44_BUSES_WHATSAPP_GROUP_ID || 'Agent Testing group',
  },
  // Daily occupancy/ASP report — builds scripts/"todaysbuses expectancy.txt"
  // automatically (missedBusesUrl for the bus numbers, then a Supabase RPC
  // for each one's Operator/Service Number/Route/Last Check In — see
  // src/todayOccupancy/expectancyBuilder.js), then runs the existing
  // scripts/todayOccupancy.py as a child process (its own logic is
  // untouched) and sends the CSV it writes.
  todayOccupancy: {
    enabled: (process.env.TODAY_OCCUPANCY_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.TODAY_OCCUPANCY_RUN_TIME || '18:00', // HH:mm, interpreted in `timezone`
    pythonBin: process.env.TODAY_OCCUPANCY_PYTHON_BIN || 'python3',
    whatsappGroupId: process.env.TODAY_OCCUPANCY_WHATSAPP_GROUP_ID || 'Agent Testing group',
    // The admin app's endpoint for which bus numbers to look up. "localhost"
    // only works if that admin app runs on the SAME machine as this
    // gateway process — true today (local testing); re-check this once
    // the job moves to the VPS, where that admin app may not be reachable
    // at this address (or may not be running there at all).
    missedBusesUrl: process.env.TODAY_OCCUPANCY_MISSED_BUSES_URL || 'http://localhost:3000/terminal44/missed-buses?days=4',
  },
  // Weekly Trugo bus arrival report — same t44_bus_bay_report Supabase RPC
  // and window convention as t44Buses, filtered to the Trugo operator,
  // CSV/caption styled like terminal44's IntrCity/Flix reports. Trugo gets
  // far fewer buses, so this runs weekly (Monday), not daily.
  trugoReport: {
    enabled: (process.env.TRUGO_REPORT_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.TRUGO_REPORT_RUN_TIME || '05:30', // HH:mm, interpreted in `timezone`
    // cron day-of-week (0=Sun..6=Sat). Default 1 = Monday. Override to test
    // on another day without editing scheduler.js — set back to 1 for real use.
    dayOfWeek: process.env.TRUGO_REPORT_DAY_OF_WEEK || '1',
    whatsappGroupId: process.env.TRUGO_REPORT_WHATSAPP_GROUP_ID || 'Agent Testing group',
  },
  // Daily Flix/IntrCity/Zing-only Redbus occupancy snapshot — runs the
  // existing opsOccupancy.py (repo root, untouched) as a child process and
  // sends BOTH the CSV it writes and the slot-count PNG it renders. Distinct
  // from todayOccupancy above, which covers every operator, not just these three.
  opsOccupancy: {
    enabled: (process.env.OPS_OCCUPANCY_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    runTime: process.env.OPS_OCCUPANCY_RUN_TIME || '12:40', // HH:mm, interpreted in `timezone`
    pythonBin: process.env.OPS_OCCUPANCY_PYTHON_BIN || 'python3',
    whatsappGroupId: process.env.OPS_OCCUPANCY_WHATSAPP_GROUP_ID || 'Agent Testing group',
  },
  // Morning "Flix plan vs Terminal 44" message (src/flixPlan/): yesterday's
  // planned Flix buses (the day sheet from the Flix sheet group) vs who came, as an Excel.
  flixPlan: {
    enabled: (process.env.FLIX_PLAN_ENABLED || 'false').toLowerCase() === 'true',
    runTime: process.env.FLIX_PLAN_RUN_TIME || '09:00', // HH:mm IST
    whatsappGroupId: process.env.FLIX_PLAN_WHATSAPP_GROUP_ID || 'Agent Testing group',
    // Group where Flix posts the day's plan as an .xlsx (src/flixPlan/sheetIntake.js); name match is a
    // case-insensitive "contains". Empty = don't read sheets from WhatsApp.
    sheetGroup: process.env.FLIX_PLAN_SHEET_GROUP ?? 'flix sheet',
    // Testing only: send the report for a sheet's date(s) as soon as the sheet is saved,
    // ignoring the "already sent" mark. Keep false on the VPS.
    sheetTest: (process.env.FLIX_PLAN_SHEET_TEST || 'false').toLowerCase() === 'true',
  },
  // Inspection reminders (src/inspectionReminders/): pending (still Scheduled)
  // Post-Trip inspections of yesterday at noon, Pre-Trip of today at 9:30 PM.
  // Disabled while INSPECTION_WA_GROUP is empty.
  inspection: {
    whatsappGroup: (process.env.INSPECTION_WA_GROUP || '').trim(),
    timezone: process.env.INSPECTION_TIMEZONE || 'Asia/Kolkata',
    morningCron: process.env.INSPECTION_MORNING_CRON || '0 12 * * *',
    eveningCron: process.env.INSPECTION_EVENING_CRON || '30 21 * * *',
    mentionNumbers: (process.env.INSPECTION_MENTION_NUMBERS || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
  // Weekly list of ACTIVE drivers whose licence is expired or expires within
  // `withinDays` (src/driverLicense/). Reads the drivers table, main Supabase.
  driverLicense: {
    enabled: (process.env.DRIVER_LICENSE_ENABLED || 'false').toLowerCase() === 'true',
    cron: process.env.DRIVER_LICENSE_CRON || '0 10 * * 1', // Monday 10:00 IST
    withinDays: parseInt(process.env.DRIVER_LICENSE_WITHIN_DAYS || '15', 10),
    whatsappGroupId: process.env.DRIVER_LICENSE_WHATSAPP_GROUP_ID || 'Agent Testing group',
    // Tagged at the bottom: WhatsApp numbers with country code, e.g. 9198xxxxxxxx.
    tags: [
      { name: 'Anudeep', number: process.env.ANUDEEP_WHATSAPP_ID || '' },
      { name: 'Uday', number: process.env.UDAY_WHATSAPP_ID || '' },
    ],
  },
  // Compliance document expiry reminders (src/complianceDocs/). Reads the
  // main Supabase project (SUPABASE_URL) — table/column names via env.
  complianceDocs: {
    enabled: (process.env.COMPLIANCE_DOCS_ENABLED || 'false').toLowerCase() === 'true',
    timezone: 'Asia/Kolkata',
    table: process.env.COMPLIANCE_TABLE || 'compliance_documents',
    vehicleColumn: process.env.COMPLIANCE_VEHICLE_COLUMN || 'vehicle_number',
    docTypeColumn: process.env.COMPLIANCE_DOCTYPE_COLUMN || 'document_type',
    expiryColumn: process.env.COMPLIANCE_EXPIRY_COLUMN || 'expiry_date',
    firstReminderDays: parseInt(process.env.COMPLIANCE_FIRST_REMINDER_DAYS || '10', 10),
    // Expired longer ago than this is treated as an old/retired record, not nagged hourly.
    expiredLookbackDays: parseInt(process.env.COMPLIANCE_EXPIRED_LOOKBACK_DAYS || '30', 10),
    // Vehicles in these statuses (vehicles table) get no reminders at all.
    vehiclesTable: process.env.COMPLIANCE_VEHICLES_TABLE || 'vehicles',
    vehiclesPlateColumn: 'vehicle_number',
    vehiclesStatusColumn: 'status',
    excludeStatuses: (process.env.COMPLIANCE_EXCLUDE_STATUSES || 'Accident').split(',').map((s) => s.trim()).filter(Boolean),
    // HH:mm IST — DMs + Ops group + "expires today" to Hustlers.
    dailyTime: process.env.COMPLIANCE_DAILY_TIME || '10:00',
    // HH:mm IST — Hustlers, documents expiring TODAY that are still not renewed.
    eveningTime: process.env.COMPLIANCE_EVENING_TIME || '17:00',
    // Expired -> Hustlers. Default: every 2 hours, 9 AM..9 PM (9, 11, 1, 3, 5, 7, 9).
    // Testing: "*/2 * * * *" = every 2 minutes. (COMPLIANCE_HOURLY_CRON = old name, still read.)
    expiredCron: process.env.COMPLIANCE_EXPIRED_CRON || process.env.COMPLIANCE_HOURLY_CRON || '0 9-21/2 * * *',
    // Personal DMs are OFF: WhatsApp kept showing them as "Waiting for this
    // message". Everything goes to the Ops group with @tags instead.
    sendDms: (process.env.COMPLIANCE_SEND_DMS || 'false').toLowerCase() === 'true',
    contacts: {
      uday: process.env.UDAY_WHATSAPP_ID || '',
      balaji: process.env.BALAJI_WHATSAPP_ID || '',
      siva: process.env.SIVA_WHATSAPP_ID || '',
    },
    opsGroup: process.env.COMPLIANCE_OPS_GROUP || 'Twilight Ops',
    hustlersGroup: process.env.COMPLIANCE_HUSTLERS_GROUP || 'Hustlers',
    // While set, EVERYTHING (DMs too) goes to this group, labelled. Set it
    // to empty in .env (COMPLIANCE_TEST_GROUP=) to send for real.
    testGroup: process.env.COMPLIANCE_TEST_GROUP !== undefined ? process.env.COMPLIANCE_TEST_GROUP : 'Agent Testing group',
  },
};

module.exports = config;
