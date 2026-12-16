const makeWASocket = require('@whiskeysockets/baileys').default;
const {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  BufferJSON,
} = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const logger = require('../utils/logger');

// Overridable so a local test session (a different phone/number) can use
// its own folder (e.g. WHATSAPP_AUTH_DIR=./baileys_auth_test) without ever
// touching the real session's ./baileys_auth — keeps the real one safe to
// carry over to the VPS later instead of repeatedly relinking it.
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || './baileys_auth';

// Baileys' internal logging is very chatty — keep it silent, we log ourselves.
const waLogger = pino({ level: 'silent' });

// The live socket. Reconnects create a NEW socket; messages already queued
// must not keep using the dead one, so every action (reply/react/download)
// resolves the socket through this reference at call time.
let currentSock = null;

// group jid → subject, so we don't refetch metadata on every message
const groupNames = new Map();

// ---- sent-message store (for WhatsApp retry requests) -----------------------
// When a recipient's phone can't decrypt a message we sent (new device, keys
// changed after a relink...), it shows "Waiting for this message" and asks us
// to RESEND it. Baileys can only do that through the `getMessage` callback,
// which needs the original message — without this store those messages stay
// stuck on "Waiting for this message" forever. Kept on disk (last 2000) so a
// gateway restart doesn't lose them.
const SENT_STORE_FILE = path.join(process.env.STORAGE_DIR || './storage', 'wa_sent_messages.json');
const SENT_STORE_MAX = 2000;
const sentMessages = new Map(); // message id -> message content
let sentStoreTimer = null;

try {
  const saved = JSON.parse(fs.readFileSync(SENT_STORE_FILE, 'utf8'), BufferJSON.reviver);
  for (const [id, message] of saved) sentMessages.set(id, message);
} catch {
  // no store yet
}

function persistSentStore() {
  clearTimeout(sentStoreTimer);
  sentStoreTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(SENT_STORE_FILE), { recursive: true });
      fs.writeFileSync(SENT_STORE_FILE, JSON.stringify([...sentMessages], BufferJSON.replacer));
    } catch (err) {
      logger.warn(`[WA] Could not save sent-message store: ${err.message}`);
    }
  }, 2000);
}

function rememberSent(sent) {
  const id = sent?.key?.id;
  if (!id || !sent.message) return;
  sentMessages.set(id, sent.message);
  while (sentMessages.size > SENT_STORE_MAX) sentMessages.delete(sentMessages.keys().next().value);
  persistSentStore();
}

async function getMessage(key) {
  const message = sentMessages.get(key.id);
  if (message) logger.info(`[WA] Re-sending message ${key.id} on recipient's retry request`);
  return message;
}

async function resolveChatName(jid) {
  if (!jid.endsWith('@g.us')) return jid.split('@')[0];
  if (groupNames.has(jid)) return groupNames.get(jid);
  try {
    const meta = await currentSock.groupMetadata(jid);
    groupNames.set(jid, meta.subject);
    return meta.subject;
  } catch (err) {
    logger.warn(`Could not fetch group metadata for ${jid}: ${err.message}`);
    return jid;
  }
}

// Disappearing-message / view-once / captioned-document wrappers nest the real
// content one level down — unwrap until we reach it.
function unwrapContent(message) {
  let content = message;
  while (
    content?.ephemeralMessage ||
    content?.viewOnceMessage ||
    content?.viewOnceMessageV2 ||
    content?.documentWithCaptionMessage
  ) {
    content = (
      content.ephemeralMessage ||
      content.viewOnceMessage ||
      content.viewOnceMessageV2 ||
      content.documentWithCaptionMessage
    ).message;
  }
  return content || {};
}

// Wraps a raw Baileys message in the whatsapp-web.js-shaped interface that
// messageHandler.js and media/extractor.js were written against, so the
// business logic is untouched by the library switch.
function adaptMessage(raw) {
  const content = unwrapContent(raw.message);
  const jid = raw.key.remoteJid;

  let type = 'unknown';
  let body = '';
  let mimetype = null;
  let filename = null;

  if (content.imageMessage) {
    type = 'image';
    body = content.imageMessage.caption || '';
    mimetype = content.imageMessage.mimetype;
  } else if (content.documentMessage) {
    type = 'document';
    body = content.documentMessage.caption || '';
    mimetype = content.documentMessage.mimetype;
    filename = content.documentMessage.fileName || null;
  } else if (content.conversation || content.extendedTextMessage) {
    type = 'chat';
    body = content.conversation || content.extendedTextMessage.text || '';
  } else {
    type = Object.keys(content)[0] || 'unknown';
  }

  return {
    type,
    body,
    mimetype,
    filename,
    fromMe: !!raw.key.fromMe,
    hasMedia: type === 'image' || type === 'document',
    id: { id: raw.key.id },
    // In a group, participant is the actual sender's JID (remoteJid is the
    // group's own JID there); in a 1:1 chat there's no participant field,
    // so remoteJid IS the sender.
    sender: raw.key.participant || raw.key.remoteJid,

    async getChat() {
      return { name: await resolveChatName(jid), id: { user: jid.split('@')[0] } };
    },

    async reply(text) {
      const sent = await currentSock.sendMessage(jid, { text }, { quoted: raw });
      return { id: { id: sent?.key?.id } };
    },

    async react(emoji) {
      await currentSock.sendMessage(jid, { react: { text: emoji, key: raw.key } });
    },

    async downloadMedia() {
      const buffer = await downloadMediaMessage(raw, 'buffer', {}, {
        logger: waLogger,
        reuploadRequest: (...args) => currentSock.updateMediaMessage(...args),
      });
      return { data: buffer.toString('base64'), mimetype };
    },

    // Baileys delivers media keys with the message event itself — the
    // whatsapp-web.js "stale snapshot" reload workaround is not needed.
    async reload() {
      return this;
    },
  };
}

async function startWhatsApp(onMessage) {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  // The WA Web version baked into the Baileys release goes stale and the
  // server then rejects the handshake with 405 (before ever sending a QR) —
  // always announce the current version instead.
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
    console.log(`Using WhatsApp Web version ${version.join('.')}`);
  } catch (err) {
    logger.warn(`Could not fetch latest WA Web version (${err.message}) — using Baileys default`);
  }

  const sock = makeWASocket({
    version,
    auth: state,
    logger: waLogger,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    getMessage, // lets Baileys resend a message a recipient couldn't decrypt
  });
  // Record everything this socket sends (reports, replies, reminders) so it can be resent on request.
  const rawSend = sock.sendMessage.bind(sock);
  sock.sendMessage = async (...args) => {
    const sent = await rawSend(...args);
    rememberSent(sent);
    return sent;
  };
  currentSock = sock;

  sock.ev.on('creds.update', saveCreds);

  // WA_PAIRING_NUMBER=91XXXXXXXXXX: link with an 8-character code instead of the QR
  // (phone: Linked devices -> Link a device -> "Link with phone number instead").
  // Only while not linked yet; a new code is printed on every (re)connect attempt.
  const pairingNumber = (process.env.WA_PAIRING_NUMBER || '').replace(/\D/g, '');
  let pairingAsked = false;

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr && pairingNumber && !state.creds.registered) {
      if (!pairingAsked) {
        pairingAsked = true;
        sock.requestPairingCode(pairingNumber)
          .then((code) => {
            const pretty = code.match(/.{1,4}/g).join('-');
            console.log(`\n🔗 WhatsApp PAIRING CODE for ${pairingNumber}: ${pretty}\n` +
              '   Phone: WhatsApp > Linked devices > Link a device > "Link with phone number instead" > enter this code.\n');
            logger.info(`WhatsApp pairing code for ${pairingNumber}: ${pretty}`);
          })
          .catch((err) => logger.error(`Could not get a pairing code: ${err.message}`));
      }
      return;
    }
    if (qr) {
      logger.info('WhatsApp QR code received — scan with your phone:');
      qrcode.generate(qr, { small: true });
      // Also print as a URL you can open in browser
      console.log(`\nOr open this in your browser to scan:\nhttps://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(qr)}\n`);
    }

    if (connection === 'open') {
      console.log('✅ WhatsApp connected and listening for messages');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        logger.error(`WhatsApp session logged out — delete ${AUTH_DIR}/ and restart to scan a new QR code.`);
        process.exit(1);
      }
      // console.log as well as winston: this line is the only clue when the
      // handshake is rejected, and it must be visible in the terminal.
      console.log(`WhatsApp disconnected (status ${statusCode}: ${lastDisconnect?.error?.message || 'unknown'}) — reconnecting in 5s...`);
      logger.warn(`WhatsApp disconnected (status ${statusCode}) — reconnecting in 5s...`);
      setTimeout(
        () => startWhatsApp(onMessage).catch((err) => logger.error(`Reconnect failed: ${err.message}`)),
        5000
      );
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    // WA_DEBUG_UPSERT=true: one line per delivered message, before any filtering (diagnostics only).
    if (process.env.WA_DEBUG_UPSERT === 'true') {
      for (const raw of messages) {
        const kinds = raw.message ? Object.keys(unwrapContent(raw.message)).join(',') : 'NO CONTENT (not decrypted?)';
        console.log(`[UPSERT-DEBUG] ${type} | chat=${raw.key?.remoteJid} | fromMe=${!!raw.key?.fromMe} | ${kinds}` +
          (raw.messageStubType != null ? ` | stub=${raw.messageStubType} ${JSON.stringify(raw.messageStubParameters || [])}` : ''));
      }
    }
    if (type !== 'notify') {
      // History sync and this account's own messages sent from the phone / WhatsApp Web
      // arrive as non-"notify". Ignored as before, with ONE exception: a document this
      // account posted in the last 10 minutes goes on with ownSync=true, and messageHandler
      // only lets it into the Flix sheet check (Flix plan .xlsx posted by us).
      for (const raw of messages) {
        if (!raw.message || !raw.key?.fromMe) continue;
        const content = unwrapContent(raw.message);
        const ageSec = Date.now() / 1000 - Number(raw.messageTimestamp || 0);
        if (!content.documentMessage || ageSec > 600) continue;
        console.log(`[UPSERT] ${type}: own document "${content.documentMessage.fileName || ''}" in ${raw.key.remoteJid}`);
        try {
          await onMessage({ ...adaptMessage(raw), ownSync: true });
        } catch (err) {
          logger.error(`Message handling error: ${err.message}`);
        }
      }
      return;
    }
    for (const raw of messages) {
      if (!raw.message) continue; // receipts, protocol updates, etc.
      try {
        await onMessage(adaptMessage(raw));
      } catch (err) {
        logger.error(`Message handling error: ${err.message}`);
      }
    }
  });

  return sock;
}

// Standalone send, for callers with no inbound message to reply to (e.g. the
// fleet-issue agent's proactive daily/escalation messages — src/fleetIssues/).
// Resolves `currentSock` at call time, same as reply()/react() above, so it
// always uses whatever socket is live right now — this is the ONLY path any
// feature should use to send WhatsApp messages; nothing may open a second
// connection. Never throws: a dead/reconnecting socket is a normal, expected
// state (see the reconnect loop above), not a crash-worthy one.
async function sendToChat(jid, content) {
  if (!currentSock) {
    logger.warn(`[WA] sendToChat: no active WhatsApp connection — message to ${jid} not sent`);
    return { success: false, error: 'not_connected' };
  }
  try {
    const sent = await currentSock.sendMessage(jid, content);
    return { success: true, id: sent?.key?.id };
  } catch (err) {
    logger.error(`[WA] sendToChat failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}

// Resolve a group's JID from its display name (subject) — for outbound-only
// sends where only a human-readable name is configured (WHATSAPP_GROUP_ID),
// with no inbound message to read a JID off of. Case-insensitive substring
// match, same convention as messageHandler.js's isMonitored(). Callers
// should cache the result: this hits the WhatsApp API every call.
async function resolveGroupJidByName(name) {
  if (!currentSock) return null;
  const groups = await currentSock.groupFetchAllParticipating();
  const target = name.trim().toLowerCase();
  for (const [jid, meta] of Object.entries(groups)) {
    const subject = (meta.subject || '').toLowerCase();
    if (subject === target || subject.includes(target)) return jid;
  }
  return null;
}

// Resolve a group by name and send to it, retrying when the WhatsApp socket
// is momentarily down ("Connection Closed" / not_connected / a reconnect in
// progress). Without this a scheduled report built at the exact moment of a
// disconnect was simply lost (Today's Occupancy, 6 Dec 2026).
// Returns { jid, id }; throws after the last attempt.
async function sendToGroupWithRetry(groupName, content, { tag = '[WA]', attempts = 5, waitMs = 60000 } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const jid = await resolveGroupJidByName(groupName);
      if (!jid) throw new Error(`Could not find WhatsApp group "${groupName}"${currentSock ? '' : ' (not connected)'}`);
      const res = await sendToChat(jid, content);
      if (!res.success) throw new Error(`Send failed: ${res.error}`);
      if (i > 1) logger.info(`${tag} Sent on attempt ${i}`);
      return { jid, id: res.id };
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        logger.warn(`${tag} Send attempt ${i}/${attempts} failed (${err.message}) — retrying in ${waitMs / 1000}s`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw new Error(`${tag} ${lastErr.message} (after ${attempts} attempts)`);
}

module.exports = { startWhatsApp, sendToChat, resolveGroupJidByName, sendToGroupWithRetry };
