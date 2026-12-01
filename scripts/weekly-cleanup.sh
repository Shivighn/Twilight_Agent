#!/usr/bin/env bash
# Weekly disk cleanup for the VPS — keeps the disk from filling up again
# (on 17 Nov 2026 a full disk broke WhatsApp and stopped driver orders).
#
# Removes ONLY things that are safe to lose:
#   - pm2 logs (all processes)           -> pm2 flush
#   - stopped Docker containers, unused (dangling) images, build cache
#   - backups of the old WhatsApp login (~/baileys_auth_*.tgz, baileys_auth_old_*, _broken_*) older than 14 days
# Never touches: baileys_auth/ (the live WhatsApp login), .env, code, the database.
#
# Installed as a user crontab entry (no sudo); see the install command in the chat / KT doc.
# Writes a short report to ~/weekly-cleanup.log (last ~300 lines kept).

set -u
LOG="$HOME/weekly-cleanup.log"
APP="$HOME/Intern_Twilight_Agent"

log() { echo "$(date '+%F %T') $*" >> "$LOG"; }
disk() { df -h / | awk 'NR==2 {print $3 " used, " $4 " free (" $5 ")"}'; }

log "===== weekly cleanup start — disk: $(disk)"

if command -v pm2 >/dev/null 2>&1; then
  pm2 flush >/dev/null 2>&1 && log "pm2 logs flushed" || log "pm2 flush FAILED"
else
  log "pm2 not found on PATH — skipped pm2 logs"
fi

if command -v docker >/dev/null 2>&1; then
  docker container prune -f >/dev/null 2>&1 && log "docker: stopped containers removed" || log "docker container prune FAILED"
  docker image prune -f >/dev/null 2>&1 && log "docker: dangling images removed" || log "docker image prune FAILED"
  docker builder prune -f >/dev/null 2>&1 && log "docker: build cache removed" || log "docker builder prune FAILED"
fi

# Old WhatsApp-login backups made while fixing connection problems (never the live baileys_auth/).
find "$HOME" -maxdepth 1 -name 'baileys_auth_backup_*.tgz' -mtime +14 -delete 2>/dev/null
find "$APP" -maxdepth 1 -type d \( -name 'baileys_auth_old_*' -o -name 'baileys_auth_broken_*' \) -mtime +14 -exec rm -rf {} + 2>/dev/null
log "old WhatsApp-login backups (>14 days) removed"

log "===== weekly cleanup done  — disk: $(disk)"

# Keep this report itself small.
tail -n 300 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
