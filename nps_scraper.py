"""
NPS Report Scraper  (revision 5 -- 3-table + view schema)

Logs into the IntrCity ops portal with Playwright (headless Chrome), fetches
THREE classes of page, and upserts into Supabase:

  /nps-report                  -> service x date matrix + per-cell popup HTML
                                 -> nps_daily_service_scores (intrcity_* cols)
                                 -> popup data (bus_number, submitted_at,
                                    free-text fields) is merged into
                                    nps_passenger_feedback later

  /nps-question-report?type=2  -> per service: per-passenger COMPLAINTS PII
                                 -> nps_passenger_feedback (complaint_tags)
                                 -> nps_tags (auto-discovered complaint tags)

  /nps-question-report?type=1  -> per service: per-passenger ACCEPTANCES PII
                                 -> nps_passenger_feedback (acceptance_tags)
                                 -> nps_tags (auto-discovered acceptance tags)

After raw passenger rows are inserted, the script aggregates them per
(service_id, report_date) and updates the our_* columns of
nps_daily_service_scores (NPS, avg rating, respondents, promoters/passives/
detractors counts) so the nps_score_verification view can compare ours vs
IntrCity's.

Page layout legend on /nps-report:
  cell text "78, 9.4 (14/20)" = "NPS, Avg Rating (Respondants/Total Sent)"
  cell tooltip ("title" attr) carries bus number, departure/arrival captains,
  and booking-source breakdown (IntrCity / Third-Parties / External / Others).

Env vars (loaded from .env, shared with bus_location_scraper.py):
  BUS_PROVIDER_CONTACT
  BUS_PROVIDER_PASSWORD
  DATABASE_URL  (or DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME)

Run modes:
  Long-running (polls every POLL_INTERVAL_SECONDS):
      python scripts/nps_report_scraper.py
  One-shot (for cron / Task Scheduler):
      python scripts/nps_report_scraper.py --once
"""

import argparse
import asyncio
import hashlib
import json
import os
import re
import sys
from datetime import date, datetime, timedelta
from html import unescape

import psycopg2
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from playwright.async_api import async_playwright

load_dotenv()

LOGIN_URL = "https://ops-partners.intrcity.com/bus_provider_users/sign_in"
DATA_URL = "https://ops-partners-reports.intrcity.com/nps-report"
QUESTION_REPORT_URL = "https://ops-partners-reports.intrcity.com/nps-question-report"
DASHBOARD_URL_GLOB = "**/dashboard/index"
POLL_INTERVAL_SECONDS = 3600

BUS_CONTACT = os.getenv("BUS_PROVIDER_CONTACT")
BUS_PASSWORD = os.getenv("BUS_PROVIDER_PASSWORD")


def is_due_for_scrape(target_date: date, now: datetime) -> bool:
    """
    Tier-aware re-scrape schedule. Cron fires every 3 hours (0 */3 * * *) and
    this function decides which trip dates each run should re-fetch:

      - Age 0-3 days  : every cron run (= every 3 hours, 8 scrapes/day)
                        — captures the 93.6% of feedback that arrives in <= 3 days
      - Age 4-7 days  : once a day at 15:00 UTC                (= 20:30 IST)
                        — captures the 6.4% trickle at lag 4-7
      - Age 8-14 days : once a week on Sundays at 15:00 UTC
                        — insurance against the long tail
      - Age > 14 days : never                                    (data is final)

    Args:
        target_date: the trip's report_date
        now:         current datetime (UTC) — used to read .hour and .weekday()
                     for the daily / weekly tier slots
    """
    age = (now.date() - target_date).days
    if age < 0:
        return False
    if age <= 3:                                # First 3 days incl. trip day
        return True                              # every 3-hour cron run
    if age <= 7:                                # Day 4 through day 7
        return now.hour == 15                    # once a day at 15:00 UTC
    if age <= 14:                               # Day 8 through day 14
        return now.weekday() == 6 and now.hour == 15  # Sundays at 15:00 UTC
    return False                                # Older than day 14


def _resolve_database_url() -> str | None:
    url = os.getenv("DATABASE_URL")
    if url:
        return url
    host = os.getenv("DB_HOST")
    port = os.getenv("DB_PORT")
    user = os.getenv("DB_USER")
    password = os.getenv("DB_PASSWORD")
    name = os.getenv("DB_NAME")
    if not all([host, port, user, password, name]):
        return None
    from urllib.parse import quote
    return f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}@{host}:{port}/{name}"


DATABASE_URL = _resolve_database_url()


# ---------------------------------------------------------------------------
# Regexes
# ---------------------------------------------------------------------------

CELL_VALUES_RE = re.compile(
    r"(-?\d+)\s*,\s*([0-9.]+)\s*\(\s*(\d+)\s*/\s*(\d+)\s*\)"
)
ONCLICK_RE = re.compile(
    r'open_survey_detail_popup\('
    r'"(?P<html>.*)"\s*,\s*'
    r'"(?P<service_name>[^"]*)"\s*,\s*'
    r'"(?P<bus_number>[^"]*)"\s*,\s*'
    r'"(?P<service_id>\d+)"\s*,\s*'
    r'"(?P<report_date>\d{4}-\d{2}-\d{2})"\s*\)\s*;?',
    re.DOTALL,
)


# ---------------------------------------------------------------------------
# Popup tag vocabulary normalisation
# ---------------------------------------------------------------------------
# IntrCity's /nps-report popup shows smartbus-sourced feedback with the raw
# smartbus tag names, not IntrCity's canonical names. We alias them to the
# canonical set so nps_tags stays unified with pre-June /nps-question-report
# entries. Type is decided by rating (or by an unambiguous catalog entry), not
# by the alias itself — because canonical tags like "Captain and Crew Behaviour"
# and "On Time Arrival and Departure" exist as BOTH complaint and acceptance.
POPUP_TAG_ALIAS: dict[str, str] = {
    "Staff Behaviour":   "Captain and Crew Behaviour",
    "Staff behavior":    "Captain and Crew Behaviour",
    "Driving":           "Rash Driving",
    "Punctuality":       "On Time Arrival and Departure",
    "Live tracking":     "Live GPS Tracking",
    "Rest stop hygiene": "Restaurant Hygiene",
    "AC":                "AC not working",
    # "Overall experience" and "Other" have no canonical equivalent — leave
    # unaliased; they become new tag names in nps_tags on first sight.
}


def canonicalise_popup_tag(name: str) -> str:
    """Map a raw popup tag name to its canonical IntrCity equivalent, or
    return the name unchanged if no alias applies."""
    return POPUP_TAG_ALIAS.get(name, name)


# ---------------------------------------------------------------------------
# /nps-report parsing  (matrix cells + popup surveys)
# ---------------------------------------------------------------------------

def _normalize_seats(s):
    """Strip whitespace around commas so '4UB, 4UC' (popup format) and
    '4UB,4UC' (question-report JSON format) both produce '4UB,4UC'."""
    if not s:
        return s
    return ','.join(part.strip() for part in s.split(','))


def _find_matrix_table(soup: BeautifulSoup):
    for table in soup.find_all("table"):
        thead = table.find("thead")
        if not thead:
            continue
        first_th = thead.find("th")
        if first_th and "Overall Avg Rating" in first_th.get_text(" ", strip=True):
            return table
    return None


def _parse_tooltip(title: str | None) -> dict:
    out = {
        "bus_number": None,
        "departure_captain": None,
        "arrival_captain": None,
        "intrcity_count": None,
        "third_parties_count": None,
        "external_agents_count": None,
        "others_count": None,
    }
    if not title:
        return out
    field_map = {
        "Bus Number": "bus_number",
        "Departure Captain": "departure_captain",
        "Arrival Captain": "arrival_captain",
        "IntrCity": "intrcity_count",
        "Third-Parties": "third_parties_count",
        "External-Agents": "external_agents_count",
        "Others": "others_count",
    }
    int_fields = {"intrcity_count", "third_parties_count", "external_agents_count", "others_count"}
    for line in title.splitlines():
        if ":" not in line:
            continue
        key, _, val = line.partition(":")
        key = key.strip()
        val = val.strip()
        col = field_map.get(key)
        if not col:
            continue
        if col in int_fields:
            try:
                out[col] = int(val)
            except ValueError:
                out[col] = None
        else:
            out[col] = val or None
    return out


def _parse_popup_row(tr) -> dict | None:
    """One <tr> from open_survey_detail_popup() represents one passenger survey.
    We later match these against question-report passenger records by
    (service_id, report_date, seat, rating) and copy the free-text fields.

    Cell layout on IntrCity's popup:
      0: journey / Seats / BP / DP
      1: rating / booking_source / submitted_at
      2: tag names (one per line — mix of complaint + acceptance; type is
         resolved later against the nps_tags catalog)
      3-5: improvements / experience / resolution free-text
    """
    tds = tr.find_all("td")
    if len(tds) < 6:
        return None

    def cell_lines(td) -> list[str]:
        parts: list[str] = []
        for elem in td.descendants:
            if isinstance(elem, str):
                cleaned = elem.strip()
                if cleaned:
                    parts.append(cleaned)
        return parts

    # Cell 0: journey / seats / BP / DP
    seats = None
    boarding_point = None
    dropping_point = None
    for line in cell_lines(tds[0]):
        if line.startswith("Seats -"):
            seats = line[len("Seats -"):].strip() or None
        elif line.startswith("BP -"):
            boarding_point = line[len("BP -"):].strip() or None
        elif line.startswith("DP -"):
            dropping_point = line[len("DP -"):].strip() or None

    # Cell 1: rating / source / submitted_at
    rating_tag = tds[1].find("b")
    rating = None
    if rating_tag:
        try:
            rating = int(rating_tag.get_text(strip=True))
        except ValueError:
            rating = None
    rating_lines = cell_lines(tds[1])
    submitted_at = None
    if len(rating_lines) > 2:
        try:
            submitted_at = datetime.strptime(rating_lines[2], "%d-%m-%Y %H:%M")
        except (ValueError, TypeError):
            submitted_at = None

    # Cell 2: tags — one per line, mixed complaint + acceptance. Type is
    # resolved by looking up each name against the nps_tags catalog later.
    tag_candidates = [line for line in cell_lines(tds[2]) if line]

    # Cells 3-5: free-form text
    improvements = tds[3].get_text("\n", strip=True) or None
    experience = tds[4].get_text("\n", strip=True) or None
    resolution = tds[5].get_text("\n", strip=True) or None

    return {
        "seats": seats,
        "boarding_point": boarding_point,
        "dropping_point": dropping_point,
        "rating": rating,
        "submitted_at": submitted_at,
        "tag_candidates": tag_candidates,
        "improvements_text": improvements,
        "experience_text": experience,
        "resolution_text": resolution,
    }


def parse_nps_page(html: str) -> tuple[list[dict], dict]:
    """Return (matrix_cells, popup_lookup).

    matrix_cells: list of one row per (service_id, report_date) with IntrCity's
                  pre-calculated numbers + tooltip metadata.
    popup_lookup: dict keyed (service_id, report_date, seat, rating) -> dict
                  with bus_number, submitted_at, free-text fields. Used to
                  enrich passenger rows after they come in from
                  /nps-question-report.
    """
    soup = BeautifulSoup(html, "html.parser")
    matrix_cells: list[dict] = []
    popup_lookup: dict[tuple, dict] = {}

    matrix = _find_matrix_table(soup)
    if not matrix:
        return matrix_cells, popup_lookup

    tbody = matrix.find("tbody")
    if not tbody:
        return matrix_cells, popup_lookup

    for tr in tbody.find_all("tr", recursive=False):
        tds = tr.find_all("td", recursive=False)
        if len(tds) < 2:
            continue

        service_label_tag = tds[0].find("label", class_="display-service-btn")
        if not service_label_tag:
            continue
        service_name = service_label_tag.get_text(" ", strip=True)
        service_id_match = re.match(r"\s*(\d+)\s*-", service_name)
        if not service_id_match:
            continue
        service_id = int(service_id_match.group(1))

        for cell in tds[1:]:
            onclick = cell.get("onclick")
            if not onclick:
                continue
            m = ONCLICK_RE.search(onclick)
            if not m:
                continue
            report_date = m.group("report_date")
            popup_html_raw = m.group("html")

            tooltip = _parse_tooltip(cell.get("title"))

            cell_text = cell.get_text(" ", strip=True)
            values = CELL_VALUES_RE.search(cell_text)
            intrcity_nps = intrcity_avg = intrcity_respondents = sent = None
            if values:
                try:
                    intrcity_nps = int(values.group(1))
                    intrcity_avg = float(values.group(2))
                    intrcity_respondents = int(values.group(3))
                    sent = int(values.group(4))
                except (ValueError, TypeError):
                    pass

            classes = cell.get("class") or []
            color_class = next(
                (c for c in classes if c.endswith("_color") or c.endswith("-color")),
                None,
            )

            matrix_cells.append({
                "service_id": service_id,
                "service_name": service_name,
                "report_date": report_date,
                "bus_number": tooltip["bus_number"],
                "departure_captain": tooltip["departure_captain"],
                "arrival_captain": tooltip["arrival_captain"],
                "intrcity_nps_score": intrcity_nps,
                "intrcity_avg_rating": intrcity_avg,
                "intrcity_respondents_count": intrcity_respondents,
                "surveys_sent": sent,
                "intrcity_count": tooltip["intrcity_count"],
                "third_parties_count": tooltip["third_parties_count"],
                "external_agents_count": tooltip["external_agents_count"],
                "others_count": tooltip["others_count"],
                "color_class": color_class,
            })

            # Parse the popup HTML for free-text per passenger
            popup_html = unescape(popup_html_raw)
            popup_soup = BeautifulSoup(f"<table>{popup_html}</table>", "html.parser")
            for survey_tr in popup_soup.find_all("tr"):
                row = _parse_popup_row(survey_tr)
                if not row or row["rating"] is None or row["seats"] is None:
                    continue
                key = (service_id, report_date, _normalize_seats(row["seats"]), row["rating"])
                # Multiple passenger rows may share a seat+rating in degenerate
                # cases; keep the last one's free-text (or merge if desired).
                popup_lookup[key] = {
                    "service_id": service_id,
                    "service_name": service_name,
                    "report_date": report_date,
                    "seat": _normalize_seats(row["seats"]),
                    "boarding_point": row["boarding_point"],
                    "dropping_point": row["dropping_point"],
                    "rating": row["rating"],
                    "bus_number": tooltip["bus_number"],
                    "submitted_at": row["submitted_at"],
                    "tag_candidates": row["tag_candidates"],
                    "improvements_text": row["improvements_text"],
                    "experience_text": row["experience_text"],
                    "resolution_text": row["resolution_text"],
                }

    return matrix_cells, popup_lookup


# ---------------------------------------------------------------------------
# /nps-question-report parsing
# ---------------------------------------------------------------------------

def _extract_user_data_json(html: str) -> dict | None:
    """The page embeds `var user_data = {...};` as a JS literal. Extract it
    via brace-balanced scan (the value is mostly-valid JSON; \\u escapes are
    handled by json.loads). The first occurrence is the main PII data --
    a second `var user_data = ...` inside a later else-branch covers a
    different modal and is ignored."""
    marker = "var user_data = "
    idx = html.find(marker)
    if idx == -1:
        return None
    start = idx + len(marker)
    if start >= len(html) or html[start] != "{":
        return None

    depth = 0
    in_string = False
    escape = False
    for i in range(start, len(html)):
        ch = html[i]
        if in_string:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
        else:
            if ch == '"':
                in_string = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    raw = html[start:i + 1]
                    try:
                        return json.loads(raw)
                    except json.JSONDecodeError as e:
                        print(f"  user_data JSON parse failed: {e}", file=sys.stderr)
                        return None
    return None


def parse_question_report(html: str, service_id: int, service_name: str,
                          tag_type: str) -> tuple[dict, set]:
    """Given a /nps-question-report HTML page (either type=1 or type=2),
    return (passengers, tags) where:
      passengers  : dict keyed by IntrCity feedback id -> partial passenger row
      tags        : set of tag NAMES that appeared on this page

    Each passenger row carries either complaint_tags or acceptance_tags
    populated (not both -- the other set is merged in later from the other
    question-report fetch)."""
    user_data = _extract_user_data_json(html)
    if not user_data:
        return {}, set()

    passengers: dict[int, dict] = {}
    tags: set[str] = set()

    for tag_key, tag_block in user_data.items():
        tag_name = tag_block.get("name") or tag_key
        tags.add(tag_name)
        day_wise = tag_block.get("day_wise_service_count") or {}
        for report_date, day_block in day_wise.items():
            for ud in (day_block.get("user_detail") or []):
                fid = ud.get("id")
                if fid is None:
                    continue
                fid = int(fid)
                if fid not in passengers:
                    passengers[fid] = {
                        "intrcity_feedback_id": fid,
                        "service_id": service_id,
                        "service_name": service_name,
                        "report_date": report_date,
                        "name": ud.get("name"),
                        "email": ud.get("email"),
                        "mobile": str(ud.get("mobile")) if ud.get("mobile") is not None else None,
                        "seat": ud.get("seat"),
                        "boarding_point": ud.get("boarding_point"),
                        "dropping_point": ud.get("dropping_point"),
                        "booking_source_code": ud.get("booking_source"),
                        "booking_source_title": ud.get("booking_source_title"),
                        "nps_source": ud.get("nps_source"),
                        "rating": ud.get("rating"),
                        "complaint_tags": [],
                        "acceptance_tags": [],
                    }
                target_col = "complaint_tags" if tag_type == "complaint" else "acceptance_tags"
                if tag_name not in passengers[fid][target_col]:
                    passengers[fid][target_col].append(tag_name)

    return passengers, tags


# ---------------------------------------------------------------------------
# DB upsert helpers
# ---------------------------------------------------------------------------

def upsert_daily_service_scores(conn, rows: list[dict]) -> None:
    """Write IntrCity's intrcity_* columns + metadata. our_* columns get
    filled later by recompute_our_metrics()."""
    if not rows:
        return
    sql = """
        insert into public.nps_daily_service_scores (
            service_id, report_date, service_name, bus_number,
            departure_captain, arrival_captain,
            intrcity_nps_score, intrcity_avg_rating, intrcity_respondents_count,
            surveys_sent,
            intrcity_count, third_parties_count, external_agents_count, others_count,
            color_class, scraped_at
        ) values (
            %(service_id)s, %(report_date)s, %(service_name)s, %(bus_number)s,
            %(departure_captain)s, %(arrival_captain)s,
            %(intrcity_nps_score)s, %(intrcity_avg_rating)s, %(intrcity_respondents_count)s,
            %(surveys_sent)s,
            %(intrcity_count)s, %(third_parties_count)s, %(external_agents_count)s, %(others_count)s,
            %(color_class)s, now()
        )
        on conflict (service_id, report_date) do update set
            service_name                = excluded.service_name,
            bus_number                  = excluded.bus_number,
            departure_captain           = excluded.departure_captain,
            arrival_captain             = excluded.arrival_captain,
            intrcity_nps_score          = excluded.intrcity_nps_score,
            intrcity_avg_rating         = excluded.intrcity_avg_rating,
            intrcity_respondents_count  = excluded.intrcity_respondents_count,
            surveys_sent                = excluded.surveys_sent,
            intrcity_count              = excluded.intrcity_count,
            third_parties_count         = excluded.third_parties_count,
            external_agents_count       = excluded.external_agents_count,
            others_count                = excluded.others_count,
            color_class                 = excluded.color_class,
            scraped_at                  = now();
    """
    with conn.cursor() as cur:
        cur.executemany(sql, rows)
    conn.commit()


def upsert_tags(conn, complaint_tags: set, acceptance_tags: set) -> None:
    """Auto-discover tags. New tags get first_seen=today; all sighted tags
    get last_seen=today."""
    today = date.today()
    payload = [{"name": n, "tag_type": "complaint",  "today": today} for n in complaint_tags] + \
              [{"name": n, "tag_type": "acceptance", "today": today} for n in acceptance_tags]
    if not payload:
        return
    sql = """
        insert into public.nps_tags (name, tag_type, first_seen, last_seen)
        values (%(name)s, %(tag_type)s, %(today)s, %(today)s)
        on conflict (name, tag_type) do update set
            last_seen = excluded.last_seen;
    """
    with conn.cursor() as cur:
        cur.executemany(sql, payload)
    conn.commit()


def load_tag_catalog(conn) -> dict[str, set[str]]:
    """Return {name: {tag_type, ...}} from nps_tags. A tag name can exist as
    both 'complaint' and 'acceptance' (UNIQUE constraint is on (name, tag_type))
    — the popup only gives us a name, so we return the full type set and let
    the caller decide how to categorise a passenger's tag."""
    catalog: dict[str, set[str]] = {}
    with conn.cursor() as cur:
        cur.execute("select name, tag_type from public.nps_tags")
        for name, tag_type in cur.fetchall():
            catalog.setdefault(name, set()).add(tag_type)
    return catalog


def upsert_passenger_feedback(conn, rows: list[dict]) -> None:
    """Insert/update one row per passenger. complaint_tags + acceptance_tags
    are PostgreSQL text[] arrays passed as Python lists.

    UUID `id` is auto-generated by the DB default (gen_random_uuid()).
    We use IntrCity's feedback record id as the conflict target instead."""
    if not rows:
        return
    sql = """
        insert into public.nps_passenger_feedback (
            intrcity_feedback_id, service_id, service_name, report_date,
            name, email, mobile,
            seat, boarding_point, dropping_point,
            booking_source_code, booking_source_title, nps_source, rating,
            complaint_tags, acceptance_tags,
            bus_number, submitted_at,
            improvements_text, experience_text, resolution_text,
            scraped_at
        ) values (
            %(intrcity_feedback_id)s, %(service_id)s, %(service_name)s, %(report_date)s,
            %(name)s, %(email)s, %(mobile)s,
            %(seat)s, %(boarding_point)s, %(dropping_point)s,
            %(booking_source_code)s, %(booking_source_title)s, %(nps_source)s, %(rating)s,
            %(complaint_tags)s, %(acceptance_tags)s,
            %(bus_number)s, %(submitted_at)s,
            %(improvements_text)s, %(experience_text)s, %(resolution_text)s,
            now()
        )
        on conflict (intrcity_feedback_id) do update set
            service_id           = excluded.service_id,
            service_name         = excluded.service_name,
            report_date          = excluded.report_date,
            name                 = excluded.name,
            email                = excluded.email,
            mobile               = excluded.mobile,
            seat                 = excluded.seat,
            boarding_point       = excluded.boarding_point,
            dropping_point       = excluded.dropping_point,
            booking_source_code  = excluded.booking_source_code,
            booking_source_title = excluded.booking_source_title,
            nps_source           = excluded.nps_source,
            rating               = excluded.rating,
            complaint_tags       = excluded.complaint_tags,
            acceptance_tags      = excluded.acceptance_tags,
            bus_number           = excluded.bus_number,
            submitted_at         = excluded.submitted_at,
            improvements_text    = excluded.improvements_text,
            experience_text      = excluded.experience_text,
            resolution_text      = excluded.resolution_text,
            scraped_at           = now();
    """
    with conn.cursor() as cur:
        cur.executemany(sql, rows)
    conn.commit()


# Same seat normalisation as _normalize_seats(), in SQL.
_SEAT_KEY_SQL = r"regexp_replace(trim({c}), '\s*,\s*', ',', 'g')"


def delete_superseded_anonymous(conn) -> tuple[int, int]:
    """Remove anonymous rows (synthetic negative ids) that duplicate another row
    for the same passenger — same service, report_date, seat and rating (one
    seat on one trip = one passenger). Without this, both copies count in the
    our_* metrics and show twice on the NPS pages.

    1. An anonymous row is saved when a rating is only in the /nps-report popup;
       IntrCity's tagged feed often lists the same passenger a day or two later
       (real id) — the anonymous copy was never removed.
    2. The synthetic id hashes submitted_at, so a changed submitted_at (it
       shifted by 5:30 once — UTC vs IST) gave the same rating a second
       anonymous id. Keep the most recently scraped one.
    Returns (tagged_dupes_deleted, anonymous_dupes_deleted)."""
    a_seat = _SEAT_KEY_SQL.format(c="a.seat")
    t_seat = _SEAT_KEY_SQL.format(c="t.seat")
    b_seat = _SEAT_KEY_SQL.format(c="b.seat")
    with conn.cursor() as cur:
        cur.execute(f"""
            delete from public.nps_passenger_feedback a
            using public.nps_passenger_feedback t
            where a.intrcity_feedback_id < 0
              and t.intrcity_feedback_id > 0
              and t.service_id = a.service_id
              and t.report_date = a.report_date
              and t.rating is not distinct from a.rating
              and {t_seat} = {a_seat}
        """)
        tagged = cur.rowcount
        cur.execute(f"""
            delete from public.nps_passenger_feedback a
            using public.nps_passenger_feedback b
            where a.intrcity_feedback_id < 0
              and b.intrcity_feedback_id < 0
              and b.intrcity_feedback_id <> a.intrcity_feedback_id
              and b.service_id = a.service_id
              and b.report_date = a.report_date
              and b.rating is not distinct from a.rating
              and {b_seat} = {a_seat}
              and (b.scraped_at, b.intrcity_feedback_id) > (a.scraped_at, a.intrcity_feedback_id)
        """)
        anon = cur.rowcount
    conn.commit()
    return tagged, anon


def recompute_our_metrics(conn) -> int:
    """Aggregate nps_passenger_feedback per (service_id, report_date) and
    write the our_* + promoters/passives/detractors columns onto
    nps_daily_service_scores. Returns the number of rows updated."""
    sql = """
        with agg as (
          select
            service_id,
            report_date,
            count(*) filter (where rating is not null)              as our_respondents_count,
            count(*) filter (where rating >= 9)                     as promoters_count,
            count(*) filter (where rating between 7 and 8)          as passives_count,
            count(*) filter (where rating <= 6)                     as detractors_count,
            round(avg(rating)::numeric, 1)                          as our_avg_rating,
            round(100.0 * (
                count(*) filter (where rating >= 9)
                - count(*) filter (where rating <= 6)
              )::numeric / nullif(count(*) filter (where rating is not null), 0)
            )::integer                                              as our_nps_score
          from public.nps_passenger_feedback
          group by service_id, report_date
        )
        update public.nps_daily_service_scores s
        set
          our_nps_score          = agg.our_nps_score,
          our_avg_rating         = agg.our_avg_rating,
          our_respondents_count  = agg.our_respondents_count,
          promoters_count        = agg.promoters_count,
          passives_count         = agg.passives_count,
          detractors_count       = agg.detractors_count,
          computed_at            = now()
        from agg
        where s.service_id = agg.service_id
          and s.report_date = agg.report_date
        returning s.service_id;
    """
    with conn.cursor() as cur:
        cur.execute(sql)
        updated = cur.rowcount
    conn.commit()
    return updated


# ---------------------------------------------------------------------------
# Playwright flow
# ---------------------------------------------------------------------------

async def login(page) -> None:
    ts = datetime.now().isoformat(timespec="seconds")
    await page.goto(LOGIN_URL, wait_until="networkidle", timeout=30000)

    if "/dashboard" in page.url:
        print(f"[{ts}] main-subdomain session still valid, skipping form fill")
    else:
        await page.fill("#bus_provider_user_contact", BUS_CONTACT)
        await page.fill("#bus_provider_user_password", BUS_PASSWORD)
        await page.click('input[type="submit"]')
        await page.wait_for_url(DASHBOARD_URL_GLOB, timeout=15000)
        print(f"[{ts}] logged in")

    token_link_selectors = [
        'a[href*="/nps-report?token="]',
        'a[href*="/bus-current-location?token="]',
        'a[href*="/schedule-report?token="]',
    ]
    last_err = None
    for selector in token_link_selectors:
        try:
            await page.wait_for_selector(selector, state="attached", timeout=10000)
            token_url = await page.get_attribute(selector, "href")
            await page.goto(token_url, wait_until="networkidle", timeout=30000)
            print(f"[{datetime.now().isoformat(timespec='seconds')}] cross-subdomain session via {selector}")
            return
        except Exception as e:
            last_err = e
            continue
    raise RuntimeError(f"could not find any token link on dashboard: {last_err}")


async def fetch_nps_report_html(page) -> str:
    await page.goto(DATA_URL, wait_until="networkidle", timeout=60000)
    search_btn = page.locator('input[name="commit"][value="Search"]')
    if await search_btn.count():
        try:
            async with page.expect_navigation(timeout=60000, wait_until="networkidle"):
                await search_btn.first.click()
        except Exception:
            await search_btn.first.click()
            await page.wait_for_load_state("networkidle", timeout=60000)
    try:
        await page.wait_for_function(
            """() => {
                const ths = document.querySelectorAll('table thead th');
                for (const th of ths) {
                    if (th.textContent.includes('Overall Avg Rating')) return true;
                }
                return false;
            }""",
            timeout=60000,
        )
    except Exception:
        await _dump_debug_html(page, reason="no_matrix")
        raise
    return await page.content()


async def fetch_question_report_html(page, service_id: int, type_: int,
                                     from_d: str, to_d: str) -> str:
    url = f"{QUESTION_REPORT_URL}?bus_service={service_id}&from_date={from_d}&to_date={to_d}&type={type_}"
    await page.goto(url, wait_until="networkidle", timeout=60000)
    return await page.content()


async def _dump_debug_html(page, reason: str) -> None:
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    path = f"scraper_debug_nps_{reason}_{ts}.html"
    try:
        html = await page.content()
        with open(path, "w", encoding="utf-8") as f:
            f.write(html)
        print(f"  -> saved debug HTML to {path} (url={page.url})")
    except Exception as dump_err:
        print(f"  -> could not save debug HTML: {dump_err}")


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------

def merge_popup_into_passengers(passengers: dict, popup_lookup: dict) -> None:
    """Add bus_number / submitted_at / improvements / experience / resolution
    to each passenger row by matching on (service_id, report_date, seat, rating).
    Fields default to None when no popup match is found.

    Seats are normalized on both sides of the join (see _normalize_seats) so
    cosmetic whitespace differences don't break the match."""
    for p in passengers.values():
        key = (p["service_id"], p["report_date"], _normalize_seats(p["seat"]), p["rating"])
        popup = popup_lookup.get(key)
        p["bus_number"]        = popup["bus_number"]        if popup else None
        p["submitted_at"]      = popup["submitted_at"]      if popup else None
        p["improvements_text"] = popup["improvements_text"] if popup else None
        p["experience_text"]   = popup["experience_text"]   if popup else None
        p["resolution_text"]   = popup["resolution_text"]   if popup else None


def _synthetic_anonymous_id(service_id, report_date, seat, rating, submitted_at) -> int:
    """Stable, deterministic negative bigint id for an anonymous (untagged)
    passenger row from the /nps-report popup. Same inputs → same id → re-scrape
    is idempotent because the upsert key (intrcity_feedback_id) stays the same."""
    s = f"{service_id}|{report_date}|{seat}|{rating}|{submitted_at}"
    h = hashlib.sha256(s.encode()).digest()
    val = int.from_bytes(h[:8], "big", signed=False) % (2 ** 62)
    return -val  # negative makes it unmistakably synthetic vs. real IntrCity ids


def build_anonymous_passengers(
    passengers: dict,
    popup_lookup: dict,
    tag_catalog: dict[str, set[str]] | None = None,
) -> tuple[list[dict], set[tuple[str, str]]]:
    """For every popup survey that has NO matching tagged passenger from
    /nps-question-report, emit an anonymous nps_passenger_feedback row.

    These are passengers where IntrCity's /nps-question-report doesn't have
    PII (e.g., smartbus_feedback-sourced rows), but the /nps-report popup
    exposes their rating + BP/DP + tag names + free-text. PII columns
    (name/email/mobile) stay NULL; the rest is populated from the popup.

    Tag categorisation (three rules, in order):
      1. Alias the raw popup name via POPUP_TAG_ALIAS so smartbus names map
         to their canonical IntrCity equivalents (e.g. "Driving" -> "Rash
         Driving"). Keeps nps_tags unified with pre-June entries.
      2. If the aliased name exists in the catalog as ONLY one type, honour
         it — even if the rating disagrees. This handles inherently-typed
         names like "AC not working" (complaint-only) or "Live GPS Tracking"
         (acceptance-only).
      3. Otherwise (both types in catalog, or name new), route by rating:
         0-6 -> complaint_tags, 7-10 -> acceptance_tags. Tags derived this
         way are collected into `new_catalog_entries` so the caller can
         upsert them into nps_tags with the derived type.

    Returns (rows, new_catalog_entries) where new_catalog_entries is a set
    of (name, tag_type) pairs the caller should insert into nps_tags."""
    tagged_keys = set()
    for p in passengers.values():
        tagged_keys.add(
            (p["service_id"], p["report_date"], _normalize_seats(p["seat"]), p["rating"])
        )

    catalog = tag_catalog or {}
    new_catalog_entries: set[tuple[str, str]] = set()
    anonymous = []
    for key, popup in popup_lookup.items():
        if key in tagged_keys:
            continue
        rating = popup.get("rating")
        complaint_tags: list[str] = []
        acceptance_tags: list[str] = []
        for raw_name in popup.get("tag_candidates") or []:
            name = canonicalise_popup_tag(raw_name)
            types = catalog.get(name, set())
            if types == {"complaint"}:
                complaint_tags.append(name)
            elif types == {"acceptance"}:
                acceptance_tags.append(name)
            else:
                # Both types (or brand-new name) — decide by rating and mark
                # the derived (name, type) for catalog upsert if it's new.
                if rating is None:
                    continue  # can't route without a rating
                if rating <= 6:
                    complaint_tags.append(name)
                    if "complaint" not in types:
                        new_catalog_entries.add((name, "complaint"))
                else:
                    acceptance_tags.append(name)
                    if "acceptance" not in types:
                        new_catalog_entries.add((name, "acceptance"))
        anonymous.append({
            "intrcity_feedback_id": _synthetic_anonymous_id(*key, popup["submitted_at"]),
            "service_id":           popup["service_id"],
            "service_name":         popup["service_name"],
            "report_date":          popup["report_date"],
            "name":                 None,
            "email":                None,
            "mobile":               None,
            "seat":                 popup["seat"],
            "boarding_point":       popup.get("boarding_point"),
            "dropping_point":       popup.get("dropping_point"),
            "booking_source_code":  None,
            "booking_source_title": None,
            "nps_source":           None,
            "rating":               rating,
            "complaint_tags":       complaint_tags,
            "acceptance_tags":      acceptance_tags,
            "bus_number":           popup["bus_number"],
            "submitted_at":         popup["submitted_at"],
            "improvements_text":    popup["improvements_text"],
            "experience_text":      popup["experience_text"],
            "resolution_text":      popup["resolution_text"],
        })
    return anonymous, new_catalog_entries


def merge_passenger_sources(complaint_passengers: dict, acceptance_passengers: dict) -> dict:
    """Both /nps-question-report?type=1 and ?type=2 can list the same passenger
    (a passive rater might pick a complaint tag AND an acceptance tag).
    Merge by id: combine both tag lists onto the same row."""
    merged: dict[int, dict] = {}
    for pid, p in complaint_passengers.items():
        merged[pid] = p
    for pid, p in acceptance_passengers.items():
        if pid in merged:
            existing = merged[pid]
            existing["acceptance_tags"] = sorted(set(existing["acceptance_tags"] + p["acceptance_tags"]))
            if not existing["complaint_tags"]:
                existing["complaint_tags"] = p["complaint_tags"]
        else:
            merged[pid] = p
    return merged


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="NPS report scraper (rev 5)")
    parser.add_argument(
        "--once",
        action="store_true",
        help="Do one scrape and exit (for cron / Task Scheduler).",
    )
    return parser.parse_args()


async def run_scrape(page, conn) -> None:
    """One full scrape pass: matrix + per-service question-reports + recompute."""
    now = datetime.now()
    today = now.date()
    # Window is 14 days back — the oldest tier in is_due_for_scrape() is age-14,
    # so anything older never makes it into due_dates_set anyway. The matrix
    # endpoint still defaults to its own 7-day window (we can't widen it);
    # /nps-question-report honours this range and brings tagged passengers
    # from up to 14 days back when a tier slot is due.
    from_d = (today - timedelta(days=14)).isoformat()
    to_d = today.isoformat()
    ts0 = now.isoformat(timespec="seconds")
    print(f"[{ts0}] scrape window {from_d} -> {to_d}")

    # Compute which dates are due in this run. Cron fires every 3h, so this
    # runs 8x/day. Each run scrapes ages 0-3 unconditionally; the 15:00 UTC
    # slot also picks up ages 4-7 (daily mid-tier); Sunday 15:00 UTC also
    # picks up ages 8-14 (weekly old-tier). Non-due dates are still parsed
    # from the IntrCity response (one call per service per type returns the
    # full window) but discarded before the DB upsert.
    due_dates_set: set[str] = set()
    skipped_dates: list[str] = []
    for a in range(15):
        d = today - timedelta(days=a)
        if is_due_for_scrape(d, now):
            due_dates_set.add(d.isoformat())
        else:
            skipped_dates.append(d.isoformat())
    print(
        f"  tier filter (run @ {now.strftime('%H:%M UTC')}, {now.strftime('%a')}):"
        f" {len(due_dates_set)} due, {len(skipped_dates)} skipped"
    )
    print(f"    due:     {', '.join(sorted(due_dates_set, reverse=True))}")
    if skipped_dates:
        print(f"    skipped: {', '.join(sorted(skipped_dates, reverse=True))}")

    # 1. /nps-report  ->  matrix + popup lookup
    nps_html = await fetch_nps_report_html(page)
    matrix_cells, popup_lookup = parse_nps_page(nps_html)
    print(f"  /nps-report parsed: matrix_cells={len(matrix_cells)} popup_rows={len(popup_lookup)}")

    if not matrix_cells:
        print("  no matrix data; aborting this run")
        return

    # 2. Upsert IntrCity-side columns of nps_daily_service_scores
    upsert_daily_service_scores(conn, matrix_cells)

    # 3. Distinct service IDs to iterate over for question-reports
    service_ids = sorted({c["service_id"] for c in matrix_cells})
    service_id_to_name = {c["service_id"]: c["service_name"] for c in matrix_cells}
    print(f"  iterating /nps-question-report for {len(service_ids)} services...")

    all_complaint_passengers: dict[int, dict] = {}
    all_acceptance_passengers: dict[int, dict] = {}
    all_complaint_tags: set[str] = set()
    all_acceptance_tags: set[str] = set()

    for sid in service_ids:
        sname = service_id_to_name[sid]
        # Complaints (type=2)
        try:
            qhtml = await fetch_question_report_html(page, sid, 2, from_d, to_d)
            p2, t2 = parse_question_report(qhtml, sid, sname, "complaint")
            all_complaint_passengers.update(p2)
            all_complaint_tags.update(t2)
        except Exception as e:
            print(f"  service {sid} type=2 fetch failed: {e}", file=sys.stderr)
        # Acceptances (type=1)
        try:
            qhtml = await fetch_question_report_html(page, sid, 1, from_d, to_d)
            p1, t1 = parse_question_report(qhtml, sid, sname, "acceptance")
            for pid, p in p1.items():
                all_acceptance_passengers[pid] = p
            all_acceptance_tags.update(t1)
        except Exception as e:
            print(f"  service {sid} type=1 fetch failed: {e}", file=sys.stderr)

    print(f"  complaint passengers: {len(all_complaint_passengers)} ({len(all_complaint_tags)} tags)")
    print(f"  acceptance passengers: {len(all_acceptance_passengers)} ({len(all_acceptance_tags)} tags)")

    # Tier filter — drop passengers whose report_date isn't due today. We still
    # pulled them from IntrCity (one call per service per type returns the full
    # 30-day range), but skipping the DB write keeps Supabase upsert volume
    # bounded to ~daily-tier + occasional mid/old-tier dates.
    pre_complaint = len(all_complaint_passengers)
    pre_acceptance = len(all_acceptance_passengers)
    all_complaint_passengers = {
        pid: p for pid, p in all_complaint_passengers.items()
        if p.get("report_date") in due_dates_set
    }
    all_acceptance_passengers = {
        pid: p for pid, p in all_acceptance_passengers.items()
        if p.get("report_date") in due_dates_set
    }
    print(
        f"  tier-filtered passengers: complaints {pre_complaint} -> {len(all_complaint_passengers)}, "
        f"acceptances {pre_acceptance} -> {len(all_acceptance_passengers)}"
    )

    # 4. Auto-discover tags — writes any newly-seen tag names from
    #    /nps-question-report first, so the catalog reload below sees them.
    upsert_tags(conn, all_complaint_tags, all_acceptance_tags)
    tag_catalog = load_tag_catalog(conn)

    # 5. Merge passenger sources & enrich with free-text from popup_lookup
    passengers = merge_passenger_sources(all_complaint_passengers, all_acceptance_passengers)
    merge_popup_into_passengers(passengers, popup_lookup)
    print(f"  merged passengers (tagged): {len(passengers)}")

    # 6. Build anonymous rows for popup surveys without a tagged match —
    #    these are passengers whose feedback source (e.g. smartbus_feedback)
    #    doesn't surface in IntrCity's /nps-question-report PII feed but
    #    IntrCity's own /nps-report popup carries their rating + BP/DP + tag
    #    names + free-text. Tag names get aliased via POPUP_TAG_ALIAS, then
    #    typed via the catalog (unambiguous entries win) or by rating (0-6
    #    complaint, 7-10 acceptance). New (name, type) pairs are auto-added
    #    to nps_tags so subsequent runs treat them as known.
    anonymous, new_catalog_entries = build_anonymous_passengers(passengers, popup_lookup, tag_catalog)
    pre_anon = len(anonymous)
    anonymous = [a for a in anonymous if a.get("report_date") in due_dates_set]
    print(f"  anonymous (untagged) passengers: {pre_anon} -> {len(anonymous)} after tier filter")
    if new_catalog_entries:
        new_complaint = {n for n, t in new_catalog_entries if t == "complaint"}
        new_acceptance = {n for n, t in new_catalog_entries if t == "acceptance"}
        upsert_tags(conn, new_complaint, new_acceptance)
        print(f"  auto-added {len(new_catalog_entries)} popup tag(s) to nps_tags: "
              f"{sorted(new_catalog_entries)}")

    # 7. Upsert all passenger feedback rows (tagged + anonymous)
    upsert_passenger_feedback(conn, list(passengers.values()) + anonymous)
    dup_tagged, dup_anon = delete_superseded_anonymous(conn)
    print(f"  removed duplicate anonymous rows: {dup_tagged} (tagged copy exists), {dup_anon} (older anonymous copy)")

    # 7. Recompute our_* columns from raw data
    updated = recompute_our_metrics(conn)
    print(f"  recomputed our_* metrics for {updated} (service_id, report_date) pairs")

    ts1 = datetime.now().isoformat(timespec="seconds")
    print(f"[{ts1}] scrape complete")


async def main() -> int:
    args = _parse_args()
    if not BUS_CONTACT or not BUS_PASSWORD:
        print("Missing BUS_PROVIDER_CONTACT / BUS_PROVIDER_PASSWORD in .env", file=sys.stderr)
        return 2
    if not DATABASE_URL:
        print("Missing DATABASE_URL in .env", file=sys.stderr)
        return 2

    conn = psycopg2.connect(DATABASE_URL)
    print(f"[{datetime.now().isoformat(timespec='seconds')}] db connected (mode={'once' if args.once else 'continuous'})")

    exit_code = 0
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, channel="chromium", args=["--disable-blink-features=AutomationControlled"])
        context = await browser.new_context(user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        await context.add_init_script("Object.defineProperty(navigator,'webdriver',{get:()=>undefined})")
        page = await context.new_page()
        try:
            await login(page)

            while True:
                ts = datetime.now().isoformat(timespec="seconds")
                try:
                    if "/sign_in" in page.url:
                        print(f"[{ts}] session expired (redirected to /sign_in), re-logging in")
                        await login(page)
                    else:
                        current_body = await page.content()
                        if "please relogin" in current_body.lower() or "after relogin" in current_body.lower():
                            print(f"[{ts}] session expired (soft relogin page), re-logging in")
                            await login(page)

                    await run_scrape(page, conn)
                except Exception as e:
                    print(f"[{ts}] scrape error: {e}", file=sys.stderr)
                    if args.once:
                        exit_code = 1

                if args.once:
                    break
                await asyncio.sleep(POLL_INTERVAL_SECONDS)
        finally:
            await context.close()
            await browser.close()
            conn.close()

    return exit_code


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        print("\nstopped")
        sys.exit(130)
