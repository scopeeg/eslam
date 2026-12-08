"""إسلام في الأحياء — تطبيق تعليمي احترافي.

واجهة طالب على طراز مكتبة Apple Books، مع فيديوهات، ملفات PDF، اختبارات،
منطقة مستقلة لولي الأمر، ولوحة تحكم كاملة للأدمن.

التشغيل:  python app.py
عند أول تشغيل يُنشأ حساب المعلم (admin) وتُطبع كلمة سره في الطرفية وتُحفظ في data/ADMIN_FIRST_PASSWORD.txt.
"""
import csv
import hashlib
import io
import json
import os
import re
import secrets
import sqlite3
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen

from flask import (Flask, Response, abort, flash, g, jsonify, redirect, send_from_directory, render_template,
                   request, send_file, session, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

try:
    import segno  # رموز QR لروابط الدعوة (pip install segno)
except ImportError:  # التطبيق يعمل بدونها، وتتعطل صور QR فقط
    segno = None


# ───────────────────────────── الإعدادات ─────────────────────────────
BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("DATA_DIR", os.path.join(BASE, "data"))
PDF_DIR = os.path.join(DATA, "pdfs")
DB_PATH = os.path.join(DATA, "app.db")
MEDIA_DIR = os.path.join(DATA, "media")
os.makedirs(PDF_DIR, exist_ok=True)
os.makedirs(MEDIA_DIR, exist_ok=True)

PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")      # مثال: https://biology.example.com
SESSION_IDLE_MINUTES = int(os.environ.get("SESSION_IDLE_MINUTES", "15"))  # بعدها يُعدّ الجهاز غير نشط ويُسمح بالدخول من جهاز آخر
GUEST_HOURS = int(os.environ.get("GUEST_HOURS", "48"))          # مدة صلاحية مشاهدة ضيف الدعوة
INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"            # حروف وأرقام دون الملتبسة (O/0 وI/1)
STUDENT_TYPES = {"center": "طالب سنتر", "online": "طالب أونلاين"}
STATIC_DIR = os.path.join(BASE, "static")


def _static_manifest():
    """بصمة واحدة لكل ملفات static؛ تغييرها يحدّث Service Worker تلقائيًا."""
    names = []
    for root, dirs, files in os.walk(STATIC_DIR):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in files:
            if name.startswith("."):
                continue
            full = os.path.join(root, name)
            names.append(os.path.relpath(full, STATIC_DIR).replace(os.sep, "/"))
    names.sort()
    digest = hashlib.sha256()
    for name in names:
        digest.update(name.encode("utf-8"))
        with open(os.path.join(STATIC_DIR, *name.split("/")), "rb") as fh:
            digest.update(fh.read())
    return digest.hexdigest()[:12], names


STATIC_VERSION, STATIC_FILES = _static_manifest()


def static_url(filename):
    """رابط ملف ثابت ببصمة الإصدار — يُخزَّن في المتصفح بأمان وبلا revalidate."""
    return "/static/" + str(filename).lstrip("/") + "?v=" + STATIC_VERSION


def _secret_key():
    env = os.environ.get("SECRET_KEY")
    if env:
        return env
    path = os.path.join(DATA, ".secret_key")
    if os.path.exists(path):
        return open(path, encoding="utf-8").read().strip()
    value = secrets.token_hex(32)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(value)
    return value


app = Flask(__name__)
app.secret_key = _secret_key()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=bool(os.environ.get("SECRET_KEY")),
    PERMANENT_SESSION_LIFETIME=timedelta(days=14),
    MAX_CONTENT_LENGTH=64 * 1024 * 1024,
)

SCHEMA = """
create table if not exists stages(
  id integer primary key autoincrement,
  name text not null,
  subtitle text,
  accent text default 'emerald',
  sort integer default 0
);
create table if not exists units(
  id integer primary key autoincrement,
  stage_id integer not null references stages(id) on delete cascade,
  title text not null,
  subtitle text,
  color1 text not null default '#34D399',
  color2 text not null default '#065F46',
  icon text default 'dna',
  sort integer default 0
);
create table if not exists lessons(
  id integer primary key autoincrement,
  unit_id integer not null references units(id) on delete cascade,
  stage_id integer not null references stages(id),
  title text not null,
  description text,
  video_url text,
  duration integer default 600,
  sort integer default 0,
  is_published integer default 1,
  created_at text default (datetime('now'))
);
create table if not exists pdfs(
  id integer primary key autoincrement,
  stage_id integer not null references stages(id) on delete cascade,
  unit_id integer references units(id) on delete set null,
  title text not null,
  description text,
  file_path text not null default '',
  drive_url text,
  allow_download integer default 1,
  size_kb integer default 0,
  created_at text default (datetime('now'))
);
create table if not exists exams(
  id integer primary key autoincrement,
  stage_id integer not null references stages(id) on delete cascade,
  unit_id integer references units(id) on delete set null,
  title text not null,
  description text,
  duration_min integer default 15,
  max_attempts integer default 2,
  pass_score integer default 60,
  is_published integer default 1,
  created_at text default (datetime('now'))
);
create table if not exists questions(
  id integer primary key autoincrement,
  exam_id integer not null references exams(id) on delete cascade,
  kind text not null default 'mcq',
  text text not null,
  options text default '[]',
  correct text default '[]',
  points real default 1,
  sort integer default 0,
  explanation text
);
create table if not exists attempts(
  id integer primary key autoincrement,
  exam_id integer not null references exams(id) on delete cascade,
  user_id integer not null references users(id) on delete cascade,
  started_at text default (datetime('now')),
  submitted_at text,
  score real default 0,
  total real default 0,
  status text default 'in_progress',
  answers text default '{}',
  feedback text default ''
);
create table if not exists users(
  id integer primary key autoincrement,
  name text not null,
  username text unique not null,
  password_hash text not null,
  role text not null default 'student',
  stage_id integer references stages(id) on delete set null,
  avatar text default 'emerald',
  is_active integer default 1,
  student_type text not null default 'online',
  card_code text,
  card_issued_at text,
  card_revoked integer not null default 0,
  created_at text default (datetime('now'))
);
create table if not exists parent_access(
  student_id integer primary key references users(id) on delete cascade,
  parent_password_hash text not null,
  failed_attempts integer default 0,
  locked_until text
);
create table if not exists login_logs(
  id integer primary key autoincrement,
  user_id integer references users(id) on delete cascade,
  logged_in_at text default (datetime('now')),
  device text,
  ip text
);
create table if not exists watch_logs(
  id integer primary key autoincrement,
  user_id integer not null references users(id) on delete cascade,
  lesson_id integer not null references lessons(id) on delete cascade,
  seconds integer default 0,
  last_position integer default 0,
  completed integer default 0,
  updated_at text default (datetime('now')),
  unique(user_id, lesson_id)
);
create table if not exists watch_days(
  user_id integer not null references users(id) on delete cascade,
  lesson_id integer not null references lessons(id) on delete cascade,
  day text not null,
  seconds integer default 0,
  primary key(user_id, lesson_id, day)
);
create table if not exists invites(
  id integer primary key autoincrement,
  code text unique not null,
  lesson_id integer not null references lessons(id) on delete cascade,
  note text,
  created_at text default (datetime('now')),
  used_at text,
  used_by integer references users(id) on delete set null,
  revoked integer default 0
);
create table if not exists settings(
  key text primary key,
  value text
);
create index if not exists idx_lessons_stage on lessons(stage_id, unit_id);
create index if not exists idx_watch_user on watch_logs(user_id);
create index if not exists idx_watch_days on watch_days(user_id, day);
create index if not exists idx_login_user on login_logs(user_id, logged_in_at);
create index if not exists idx_attempts_user on attempts(user_id, exam_id);
"""


LETTERS = ["أ", "ب", "ج", "د", "هـ", "و"]
KINDS = {"mcq": "اختيار من متعدد", "truefalse": "صح وخطأ", "short": "كتابة نص قصير", "essay": "مقالي"}

# ───────────────────────────── قاعدة البيانات ─────────────────────────────

def connect():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    # journal_mode=wal يُضبط مرة واحدة في init_db (خاصية ثابتة في ملف قاعدة البيانات).
    conn.execute("pragma synchronous=normal")
    conn.execute("pragma busy_timeout=5000")
    conn.execute("pragma foreign_keys=on")
    return conn


def db():
    if "db" not in g:
        g.db = connect()
    return g.db


@app.teardown_appcontext
def _close_db(_exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def rows(sql, args=()):
    return [dict(r) for r in db().execute(sql, args).fetchall()]


def row(sql, args=()):
    found = db().execute(sql, args).fetchone()
    return dict(found) if found else None


def run(sql, args=()):
    cur = db().execute(sql, args)
    db().commit()
    return cur.lastrowid


def migrate_db(conn):
    """يضيف الأعمدة الجديدة إلى قاعدة بيانات قديمة دون المساس ببياناتها."""
    def columns(table):
        return {r[1] for r in conn.execute(f"pragma table_info({table})")}

    users = columns("users")
    if "phone" not in users:
        conn.execute("alter table users add column phone text")
    if "parent_phone" not in users:
        conn.execute("alter table users add column parent_phone text")
    if "approved" not in users:
        # «بانتظار الموافقة» و«معطّل» حالتان مختلفتان: من سبق له الدخول يُعد مقبولًا.
        conn.execute("alter table users add column approved integer not null default 1")
        conn.execute("""update users set approved=0 where role='student' and is_active=0
                        and id not in (select user_id from login_logs where user_id is not null)""")
    if "session_token" not in users:
        conn.execute("alter table users add column session_token text")
    if "last_seen_at" not in users:
        conn.execute("alter table users add column last_seen_at text")
    if "student_type" not in users:
        conn.execute("alter table users add column student_type text not null default 'online'")
    if "card_code" not in users:
        conn.execute("alter table users add column card_code text")
    if "card_issued_at" not in users:
        conn.execute("alter table users add column card_issued_at text")
    if "card_revoked" not in users:
        conn.execute("alter table users add column card_revoked integer not null default 0")

    # كل طالب له كود بطاقة فريد يُطبع عليه QR/باركود، ويُستخدم للدخول من السنتر.
    def fresh_card_code():
        while True:
            value = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(10))
            if not conn.execute("select 1 from users where card_code=?", (value,)).fetchone():
                return value

    for record in conn.execute(
            """select id from users where role='student' and (card_code is null or card_code='')""").fetchall():
        conn.execute(
            "update users set card_code=?, card_issued_at=coalesce(card_issued_at, ?) where id=?",
            (fresh_card_code(), now_str(), record[0]),
        )
    conn.execute("create unique index if not exists idx_users_card_code on users(card_code) where card_code is not null")
    access = columns("parent_access")
    for name in ("wa_status", "wa_sent_at", "wa_error"):
        if name not in access:
            conn.execute(f"alter table parent_access add column {name} text")
    pdfs = columns("pdfs")
    if "drive_url" not in pdfs:
        # الملفات الجديدة تُخزَّن كروابط Google Drive بدل رفعها على السيرفر.
        conn.execute("alter table pdfs add column drive_url text")
    conn.execute("create unique index if not exists idx_users_phone on users(phone) where phone is not null")
    conn.commit()


def init_db():
    conn = connect()
    try:
        conn.execute("pragma journal_mode=wal")
        conn.executescript(SCHEMA)
        conn.commit()
        migrate_db(conn)
        seed_data(conn)
    finally:
        conn.close()


def now_str(offset_days=0):
    dt = datetime.now(timezone.utc) + timedelta(days=offset_days)
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def utcnow():
    return datetime.now(timezone.utc)


# ───────────────────────────── أدوات مساعدة ─────────────────────────────
def parse_dt(value):
    if not value:
        return None
    value = str(value).replace("T", " ").replace("Z", "")
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(value[:26], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def normalize(text):
    text = str(text or "").strip().lower()
    text = re.sub(r"[\u064B-\u0652\u0670\u0640]", "", text)
    for a, b in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ى", "ي"), ("ة", "ه")):
        text = text.replace(a, b)
    return re.sub(r"\s+", " ", text)


def sec_to_clock(value):
    try:
        value = max(0, int(value or 0))
    except (TypeError, ValueError):
        value = 0
    return f"{value // 60}:{value % 60:02d}"


def human_minutes(value):
    try:
        minutes = max(0, int(value or 0)) // 60
    except (TypeError, ValueError):
        minutes = 0
    if minutes >= 60:
        return f"{minutes // 60} س {minutes % 60} د"
    return f"{minutes} د"


MONTHS_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو",
             "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"]
DAYS_AR = ["الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد"]


def pretty_day(value):
    dt = parse_dt(value)
    if not dt:
        return "-"
    return f"{DAYS_AR[dt.weekday()]} {dt.day} {MONTHS_AR[dt.month - 1]}"


def time_ago(value):
    dt = parse_dt(value)
    if not dt:
        return "-"
    diff = utcnow() - dt
    if diff.total_seconds() < 90:
        return "الآن"
    if diff.days == 0:
        return f"منذ {max(1, int(diff.total_seconds() // 3600))} ساعة" if diff.total_seconds() >= 3600 else f"منذ {int(diff.total_seconds() // 60)} دقيقة"
    if diff.days == 1:
        return "أمس"
    return f"منذ {diff.days} يوم"


@app.template_filter("initial")
def f_initial(value):
    """أول حرف مفيد من الاسم (يتجاوز الألقاب مثل: الأستاذ / د.)."""
    text = (value or "").strip()
    for title in ("الأستاذ", "الاستاذ", "الأستاذة", "الاستاذة", "أستاذ", "استاذ", "الدكتور", "الدكتورة", "دكتور", "د.", "أ."):
        if text.startswith(title + " "):
            text = text[len(title):].strip()
            break
    return text[:1] or "؟"


@app.template_filter("dur")
def f_dur(value):
    return sec_to_clock(value)


@app.template_filter("mins")
def f_mins(value):
    return human_minutes(value)


@app.template_filter("day_ar")
def f_day_ar(value):
    return pretty_day(value)


@app.template_filter("ago")
def f_ago(value):
    return time_ago(value)


@app.template_filter("kind_ar")
def f_kind(value):
    return KINDS.get(value, value)


@app.template_filter("pct")
def f_pct(value, total):
    try:
        return round(max(0, float(value)) / max(1, float(total)) * 100)
    except (TypeError, ValueError, ZeroDivisionError):
        return 0


@app.template_filter("tojson_pretty")
def f_json(value):
    return json.dumps(value, ensure_ascii=False)


VIDEO_FILE_EXTENSIONS = (".mp4", ".m4v", ".webm", ".ogv", ".mov")

EMBED_PROVIDERS = (
    ("youtube.com", "youtube"),
    ("youtu.be", "youtube"),
    ("youtube-nocookie.com", "youtube"),
    ("vimeo.com", "vimeo"),
    ("dailymotion.com", "dailymotion"),
    ("dai.ly", "dailymotion"),
    ("drive.google.com", "drive"),
    ("drive.usercontent.google.com", "drive"),
    ("iframe.mediadelivery.net", "iframe"),
    ("video.bunnycdn.com", "iframe"),
)


def _youtube_embed(video_id):
    query = urlencode({"rel": 0, "modestbranding": 1, "playsinline": 1})
    return f"https://www.youtube-nocookie.com/embed/{video_id}?{query}"


def _youtube_id(url, host, path, query):
    if "youtu.be" in host:
        return path.strip("/").split("/")[0]
    if path.startswith("/watch"):
        return (query.get("v") or [""])[0]
    for prefix in ("/shorts/", "/live/", "/embed/"):
        if path.startswith(prefix):
            return path[len(prefix):].strip("/").split("/")[0]
    return ""


def video_source(url):
    """يحوّل رابط الفيديو إلى نوع المشغّل ورابط العرض: يوتيوب، فيميو، ديلي موشن، جوجل درايف، أو ملف مباشر."""
    raw = (url or "").strip()
    if not raw:
        return {"kind": "none", "src": "", "label": ""}

    parts = urlsplit(raw if "//" in raw else "//" + raw)
    host = parts.netloc.lower()
    path = parts.path
    query = parse_qs(parts.query)

    label = host.replace("www.", "") or "الرابط"

    for domain, provider in EMBED_PROVIDERS:
        if domain in host:
            if provider == "youtube":
                video_id = _youtube_id(raw, host, path, query)
                if video_id:
                    return {"kind": "youtube", "src": _youtube_embed(video_id), "label": "YouTube"}
            elif provider == "vimeo":
                found = re.search(r"vimeo\.com/(?:video/)?(\d+)", raw)
                if found:
                    return {"kind": "vimeo", "src": f"https://player.vimeo.com/video/{found.group(1)}", "label": "Vimeo"}
            elif provider == "dailymotion":
                found = re.search(r"(?:dailymotion\.com/(?:video|embed/video/)|dai\.ly)/([\w-]+)", raw)
                if found:
                    return {"kind": "iframe", "src": f"https://www.dailymotion.com/embed/video/{found.group(1)}", "label": "Dailymotion"}
            elif provider == "drive":
                found = re.search(r"/d/([\w-]+)", path) or re.search(r"(?:^|[?&])id=([\w-]+)", parts.query)
                if found:
                    # روابط التحميل المباشر تُشغَّل داخل مشغّل الفيديو، وغيرها تُعرض في إطار Google.
                    if "export=download" in raw or host.startswith("drive.usercontent"):
                        return {"kind": "file", "src": f"https://drive.google.com/uc?export=download&id={found.group(1)}", "label": "Google Drive"}
                    return {"kind": "iframe", "src": f"https://drive.google.com/file/d/{found.group(1)}/preview", "label": "Google Drive"}
            else:
                return {"kind": "iframe", "src": raw, "label": label}
            break

    if path.lower().endswith(VIDEO_FILE_EXTENSIONS):
        return {"kind": "file", "src": raw, "label": label}
    if re.search(r"/embed/|/player", path):
        return {"kind": "iframe", "src": raw, "label": label}
    return {"kind": "file", "src": raw, "label": label}


def drive_file_id(url):
    """يستخرج معرّف ملف Google Drive من أي صيغة مشاركة شائعة."""
    raw = (url or "").strip()
    if not raw:
        return ""
    found = re.search(r"/d/([A-Za-z0-9_-]{10,})", raw) or re.search(r"[?&]id=([A-Za-z0-9_-]{10,})", raw)
    return found.group(1) if found else ""


def drive_preview_url(url):
    file_id = drive_file_id(url)
    return f"https://drive.google.com/file/d/{file_id}/preview" if file_id else ""


def drive_download_url(url):
    file_id = drive_file_id(url)
    return f"https://drive.google.com/uc?export=download&id={file_id}" if file_id else ""


def get_setting(key, default=""):
    found = row("select value from settings where key=?", (key,))
    return found["value"] if found else default


def activity_dates(uid):
    dates = set()
    for r in rows("select substr(logged_in_at,1,10) d from login_logs where user_id=?", (uid,)):
        dates.add(r["d"])
    for r in rows("select distinct day d from watch_days where user_id=? and seconds>0", (uid,)):
        dates.add(r["d"])
    return dates


def streak_for(uid):
    dates = activity_dates(uid)
    if not dates:
        return 0
    cursor = utcnow().date()
    if cursor.isoformat() not in dates:
        cursor -= timedelta(days=1)
    count = 0
    while cursor.isoformat() in dates:
        count += 1
        cursor -= timedelta(days=1)
    return count


def student_stats(uid):
    totals = row(
        """select coalesce(sum(seconds),0) sec,
                  coalesce(sum(case when completed=1 then 1 else 0 end),0) done,
                  count(*) started
           from watch_logs where user_id=?""",
        (uid,),
    )
    exams = row(
        """select count(*) attempts,
                  coalesce(avg(case when total>0 then score*100.0/total end),0) avg,
                  coalesce(max(case when total>0 then score*100.0/total end),0) best
           from attempts where user_id=? and status!='in_progress'""",
        (uid,),
    )
    return {
        "seconds": totals["sec"],
        "minutes": totals["sec"] // 60,
        "completed": totals["done"],
        "started": totals["started"],
        "attempts": exams["attempts"],
        "avg": round(exams["avg"] or 0),
        "best": round(exams["best"] or 0),
        "streak": streak_for(uid),
    }


def weekly_series(uid, days=7):
    start = (utcnow().date() - timedelta(days=days - 1)).isoformat()
    found = {r["d"]: r["s"] for r in rows(
        "select day d, sum(seconds) s from watch_days where user_id=? and day>=? group by day", (uid, start))}
    series = []
    for i in range(days):
        day = utcnow().date() - timedelta(days=days - 1 - i)
        dt = datetime(day.year, day.month, day.day)
        series.append({"day": day.isoformat(), "label": DAYS_AR[dt.weekday()][:3], "seconds": found.get(day.isoformat(), 0)})
    return series


def lesson_progress(lesson, watch):
    if not watch:
        return 0
    if watch.get("completed"):
        return 100
    duration = max(1, lesson.get("duration") or 1)
    return min(99, round((watch.get("last_position") or 0) / duration * 100))


def stage_lessons(stage_id, include_hidden=False):
    sql = """select l.*, u.title unit_title, u.subtitle unit_subtitle, u.color1, u.color2,
                    u.icon unit_icon, u.sort unit_sort
             from lessons l join units u on u.id=l.unit_id
             where l.stage_id=?"""
    if not include_hidden:
        sql += " and l.is_published=1"
    sql += " order by u.sort, l.sort, l.id"
    return rows(sql, (stage_id,))


# ───────────────────────────── أرقام الهاتف ─────────────────────────────
COUNTRY_CODE = os.environ.get("DEFAULT_COUNTRY_CODE", "20")  # مصر
ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def normalize_phone(value):
    """يوحّد رقم الهاتف إلى الصيغة الدولية بدون + (مثل 201012345678)، أو "" إن كان غير صالح."""
    text = str(value or "").translate(ARABIC_DIGITS).strip()
    text = re.sub(r"[\s\-().\u200e\u200f]", "", text)
    if not re.fullmatch(r"\+?[0-9]+", text):
        return ""
    if text.startswith("+"):
        digits = text[1:]
    elif text.startswith("00"):
        digits = text[2:]
    elif text.startswith("0"):
        digits = COUNTRY_CODE + text[1:]
    elif text.startswith(COUNTRY_CODE) and len(text) >= 11:
        digits = text
    elif COUNTRY_CODE == "20" and len(text) == 10 and text.startswith("1"):
        digits = COUNTRY_CODE + text
    else:
        return ""
    if digits.startswith("20"):
        return digits if re.fullmatch(r"201[0125][0-9]{8}", digits) else ""
    return digits if 8 <= len(digits) <= 15 else ""


@app.template_filter("phone")
def f_phone(value):
    """عرض الرقم بالصيغة المحلية المألوفة: 01012345678."""
    if not value:
        return ""
    if value.startswith(COUNTRY_CODE):
        return "0" + value[len(COUNTRY_CODE):]
    return "+" + value


def find_user_by_login(identifier):
    """الدخول برقم هاتف الطالب، أو باسم المستخدم (للمعلم والحسابات القديمة)."""
    phone = normalize_phone(identifier)
    if phone:
        found = row("select * from users where phone=?", (phone,))
        if found:
            return found
    return row("select * from users where username=? collate nocase", (identifier,))


# ───────────────────────────── بطاقات الطلاب (QR + باركود) ─────────────────────────────
def normalize_card_code(value):
    """ينظّف كود البطاقة: حروف إنجليزية كبيرة وأرقام فقط."""
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())[:20]


def new_card_code():
    """ينشئ كود بطاقة فريدًا من 10 حروف/أرقام (بدون O/0 وI/1 الملتبسة)."""
    while True:
        code = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(10))
        if not row("select 1 from users where card_code=?", (code,)):
            return code


def find_user_by_card(value):
    code = normalize_card_code(value)
    if not code:
        return None
    return row("select * from users where card_code=? collate nocase", (code,))


# جدول Code 39: كل رمز 9 عناصر (بار/فراغ) وثلاثة منها عريضة.
CODE39 = {
    "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn",
    "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw",
    "8": "wnnwnnwnn", "9": "nnwwnnwnn", "A": "wnnnnwnnw", "B": "nnwnnwnnw",
    "C": "wnwnnwnnn", "D": "nnnnwwnnw", "E": "wnnnwwnnn", "F": "nnwnwwnnn",
    "G": "nnnnnwwnw", "H": "wnnnnwwnn", "I": "nnwnnwwnn", "J": "nnnnwwwnn",
    "K": "wnnnnnnww", "L": "nnwnnnnww", "M": "wnwnnnnwn", "N": "nnnnwnnww",
    "O": "wnnnwnnwn", "P": "nnwnwnnwn", "Q": "nnnnnnwww", "R": "wnnnnnwwn",
    "S": "nnwnnnwwn", "T": "nnnnwnwwn", "U": "wwnnnnnnw", "V": "nwwnnnnnw",
    "W": "wwwnnnnnn", "X": "nwnnwnnnw", "Y": "wwnnwnnnn", "Z": "nwwnwnnnn",
    "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "$": "nwnwnwnnn",
    "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn", "*": "nwnnwnwnn",
}


def code39_svg(value, module=2, height=46):
    """يرسم باركود Code 39 كـ SVG (بدون مكتبات خارجية) للطباعة والمسح الضوئي."""
    text = "*" + normalize_card_code(value) + "*"
    if len(text) <= 2 or any(ch not in CODE39 for ch in text):
        return ""
    x = module * 10  # الهامش الأبيض المطلوب قبل الباركود
    bars = []
    for index, ch in enumerate(text):
        for position, element in enumerate(CODE39[ch]):
            width = module * (3 if element == "w" else 1)
            if position % 2 == 0:  # العناصر الزوجية بارات سوداء
                bars.append(f'<rect x="{x}" y="0" width="{width}" height="{height}"/>')
            x += width
        if index < len(text) - 1:
            x += module  # الفراغ بين الرموز
    total = x + module * 10
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {height}" '
            f'preserveAspectRatio="none" role="img" aria-label="باركود {value}">'
            f'<rect width="{total}" height="{height}" fill="#ffffff"/>'
            f'<g fill="#06281c" shape-rendering="crispEdges">{"".join(bars)}</g></svg>')


def read_student_form(student_id=None, current=None):
    """يقرأ بيانات الطالب من النموذج ويتحقق منها. يعيد (البيانات، رسالة الخطأ)."""
    requested_type = request.form.get("student_type") or (current or {}).get("student_type") or "online"
    data = {
        "name": " ".join(request.form.get("name", "").split()),
        "phone_raw": request.form.get("phone", "").strip(),
        "parent_phone_raw": request.form.get("parent_phone", "").strip(),
        "stage_id": request.form.get("stage_id", type=int) or 0,
        "password": request.form.get("password", ""),
        "student_type": requested_type if requested_type in STUDENT_TYPES else "online",
    }
    data["phone"] = normalize_phone(data["phone_raw"])
    data["parent_phone"] = normalize_phone(data["parent_phone_raw"])
    # عند تعديل حساب قديم بلا أرقام يمكن ترك خانة الرقم فارغة.
    optional = current is not None
    if not data["name"]:
        return data, "اكتب اسم الطالب."
    for key, label, had in (("phone", "رقم هاتف الطالب", "phone"), ("parent_phone", "رقم هاتف ولي الأمر", "parent_phone")):
        if not data[key]:
            if optional and not data[key + "_raw"] and not current.get(had):
                data[key] = None
                continue
            return data, f"{label} غير صحيح. مثال: 01012345678"
    if data["phone"] and data["phone"] == data["parent_phone"]:
        return data, "رقم هاتف ولي الأمر يجب أن يختلف عن رقم الطالب."
    if data["phone"] and row("select id from users where (phone=? or username=?) and id!=?",
                             (data["phone"], data["phone"], student_id or 0)):
        return data, "رقم هاتف الطالب مسجّل بالفعل."
    if not row("select id from stages where id=?", (data["stage_id"],)):
        return data, "اختر المرحلة الدراسية."
    if (current is None or data["password"]) and len(data["password"]) < 4:
        return data, "كلمة السر يجب أن تكون 4 أحرف على الأقل."
    return data, ""


def insert_student(data, approved):
    return run(
        """insert into users(name, username, password_hash, role, stage_id, avatar, is_active,
                             approved, phone, parent_phone, student_type, card_code, card_issued_at)
           values(?,?,?,'student',?,?,?,?,?,?,?,?,?)""",
        (data["name"], data["phone"], generate_password_hash(data["password"]), data["stage_id"],
         ["emerald", "ocean", "violet", "amber", "rose"][data["stage_id"] % 5],
         int(approved), int(approved), data["phone"], data["parent_phone"],
         data["student_type"], new_card_code(), now_str()),
    )


# ───────────────────────────── واتساب وولي الأمر ─────────────────────────────
WA_KEYS = ("site_url",)


def wa_config():
    return {key: get_setting(key, "") for key in WA_KEYS}


def wa_ready(config):
    # يدوي فقط: دائماً جاهز إذا كان هناك رقم هاتف
    return True


def parent_message(student_name, password):
    lines = [
        "مرحبًا، هذه رسالة من منصة «إسلام في الأحياء».",
        f"ولي أمر الطالب: {student_name}",
        f"كلمة سر ولي الأمر: {password}",
        "للمتابعة: سجّل الدخول بحساب الطالب ثم افتح «منطقة ولي الأمر».",
    ]
    site = get_setting("site_url", "")
    if site:
        lines.append(site)
    lines.append("يمكنك تغيير كلمة السر من داخل منطقة ولي الأمر.")
    return "\n".join(lines)


def send_whatsapp(phone, text, code):
    """إرسال يدوي فقط: يعيد رابط wa.me ليفتحه المعلم في المتصفح."""
    if not phone:
        return "manual", "رقم ولي الأمر غير مسجّل."
    link = f"https://wa.me/{phone}?text={quote(text)}"
    return "manual", link


def issue_parent_password(student):
    """ينشئ كلمة سر جديدة لولي الأمر، ويحفظ رابط واتساب جاهز للضغط."""
    password = f"{secrets.randbelow(900000) + 100000}"
    run("""insert into parent_access(student_id, parent_password_hash) values(?,?)
           on conflict(student_id) do update set parent_password_hash=excluded.parent_password_hash,
             failed_attempts=0, locked_until=null""",
        (student["id"], generate_password_hash(password)))
    text = parent_message(student["name"], password)
    status, link = send_whatsapp(student["parent_phone"], text, password)
    run("update parent_access set wa_status=?, wa_sent_at=?, wa_error=? where student_id=?",
        (status, now_str(), None, student["id"]))
    # status دائماً "manual" و link هو رابط wa.me
    session["wa_manual"] = {
        "name": student["name"],
        "password": password,
        "phone": f_phone(student["parent_phone"]),
        "link": link,
    }
    flash("كلمة سر ولي الأمر جاهزة. اضغط الزر أدناه لإرسالها عبر واتساب.", "info")
    return status


# ───────────────────────────── الدخول والصلاحيات ─────────────────────────────
@app.before_request
def load_user():
    g.user = None
    g.real_admin = None
    g.guest_invite = None
    # الملفات الثابتة وعامل الخدمة لا يحتاجان جلسة: لا نفتح SQLite لهما إطلاقًا.
    if request.endpoint in ("static", "service_worker"):
        return
    uid = session.get("uid")
    if uid:
        found = row("select * from users where id=?", (uid,))
        if found and found["is_active"] and found["role"] == "guest":
            invite = row("select * from invites where used_by=? and revoked=0", (found["id"],))
            used = parse_dt(invite["used_at"]) if invite else None
            if invite and used and utcnow() - used <= timedelta(hours=GUEST_HOURS):
                g.user = found
                g.guest_invite = invite
            else:
                session.clear()
        elif found and found["is_active"] and found["role"] == "student" \
                and session.get("tok") != found["session_token"]:
            # سُجّل دخول هذا الحساب من جهاز آخر بعد هذه الجلسة: جلسة واحدة نشطة لكل طالب
            session.clear()
            flash("سُجّل الدخول بهذا الحساب من جهاز آخر، فتم إنهاء الجلسة هنا. الحساب يعمل على جهاز واحد فقط.", "info")
        elif found and found["is_active"]:
            g.user = found
            if found["role"] == "student" and request.endpoint not in ("api_watch", "api_complete"):
                # التحديث عند تصفّح الصفحات فقط، لا مع كل نبضة تقدّم (1000 عميل = آلاف الكتابات).
                seen = parse_dt(found["last_seen_at"])
                if not seen or (utcnow() - seen).total_seconds() > 60:
                    run("update users set last_seen_at=? where id=?", (now_str(), found["id"]))
            if found["role"] == "admin" and session.get("preview_uid"):
                previewed = row("select * from users where id=? and role='student'", (session.get("preview_uid"),))
                if previewed and previewed["is_active"]:
                    g.real_admin = found
                    g.user = previewed
                else:
                    session.pop("preview_uid", None)
        else:
            session.clear()


@app.before_request
def csrf_origin_guard():
    if request.method == "POST":
        origin = request.headers.get("Origin")
        if origin:
            if origin.rstrip("/") != request.host_url.rstrip("/"):
                abort(403)
        else:
            # بعض المتصفحات لا ترسل Origin: نتحقق من المضيف في Referer إن وُجد.
            referer = request.headers.get("Referer")
            if referer and urlsplit(referer).netloc.lower() != request.host.lower():
                abort(403)


def is_admin():
    """الأدمن الحقيقي — يظل أمينًا حتى داخل وضع المعاينة."""
    if g.get("real_admin"):
        return True
    return bool(g.user) and g.user["role"] == "admin"


def login_required(role=None):
    def decorator(fn):
        @wraps(fn)
        def inner(*args, **kwargs):
            if not g.user:
                return redirect(url_for("login", next=request.path))
            if role == "admin":
                if is_admin():
                    return fn(*args, **kwargs)
                flash("هذه المساحة مخصصة لحساب المعلم.", "info")
                return redirect("/")
            if role == "student" and g.user["role"] == "admin":
                flash("هذه الصفحة لحساب الطالب. استخدم «معاينة كطالب» من لوحة التحكم.", "info")
                return redirect("/admin")
            if role and g.user["role"] != role:
                flash("لا تملك صلاحية الوصول لهذه الصفحة.", "info")
                return redirect("/")
            return fn(*args, **kwargs)
        return inner
    return decorator


student_required = login_required("student")


def api_student_required(fn):
    """واجهات الطالب (JSON): المعلم في وضع المعاينة يحصل على 403 بدل التحويل إلى لوحة التحكم."""
    guarded = student_required(fn)

    @wraps(fn)
    def inner(*args, **kwargs):
        if not g.user:
            return jsonify(ok=False, error="session_ended"), 401
        if g.user and g.user["role"] == "admin":
            return jsonify(ok=False, error="معاينة فقط"), 403
        if g.user and g.user["role"] == "guest":
            return fn(*args, **kwargs)
        return guarded(*args, **kwargs)
    return inner
admin_required = login_required("admin")


def preview_block():
    """يمنع تعديل بيانات الطلاب أثناء معاينة الأدمن."""
    return g.get("real_admin") is not None


@app.after_request
def static_cache_headers(response):
    """روابط static تحمل بصمة الإصدار: تُخزَّن نهائيًا في المتصفح/الـ CDN بأمان."""
    if request.endpoint == "static" and response.status_code == 200:
        if "v" in request.args:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["Cache-Control"] = "public, max-age=3600"
    elif response.mimetype == "text/html" and "Cache-Control" not in response.headers:
        # صفحات التطبيق خاصة بكل جلسة/صلاحية؛ لا تُخزَّن في أي كاش مشترك.
        response.headers["Cache-Control"] = "private, no-cache, must-revalidate, max-age=0"
    return response


PROTECT_ADMIN = os.environ.get("PROTECT_ADMIN", "1") != "0"

_CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com https://player.vimeo.com https://f.vimeocdn.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://vimeo.com https://api.dailymotion.com",
    "frame-src https:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
])


@app.after_request
def security_headers(response):
    """رؤوس أمان لكل الاستجابات: تمنع التضمين الخارجي وتخفي عنوان الصفحة عن المواقع الأخرى."""
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "SAMEORIGIN")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()")
    h.setdefault("Cross-Origin-Resource-Policy", "same-origin")
    secure = request.is_secure or request.headers.get("X-Forwarded-Proto", "").lower() == "https"
    csp = _CSP + ("; upgrade-insecure-requests" if secure else "")
    if response.mimetype == "text/html":
        h.setdefault("Content-Security-Policy", csp)
    if secure:
        h.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    # صفحات التطبيق لا تُفهرس في محركات البحث (الصفحة الرئيسية للزوار مستثناة)
    if request.path != "/" and response.mimetype == "text/html":
        h.setdefault("X-Robots-Tag", "noindex, nofollow, noarchive")
    return response


@app.context_processor
def inject_globals():
    return {
        "protect_admin": PROTECT_ADMIN,
        "user": g.get("user"),
        "real_admin": g.get("real_admin"),
        "previewing": bool(g.get("real_admin")),
        "letters": LETTERS,
        "guest_hours": GUEST_HOURS,
        "kinds": KINDS,
        "path": request.path,
        "nav_stages": rows("select id, name from stages order by sort, id") if is_admin() else [],
        "nav_stage": request.args.get("stage", type=int) if request.path == "/admin/content" else None,
        "now_year": utcnow().year,
        "tagline": "منهج الأحياء بلمسة مختلفة",
        "static_version": STATIC_VERSION,
        "static_url": static_url,
    }


# ───────────────────────────── الصفحة العامة ─────────────────────────────
@app.route("/")
def index():
    """لا توجد صفحة رئيسية: أول صفحة هي تسجيل الدخول."""
    if g.user:
        if g.user["role"] == "guest":
            return redirect(f"/lesson/{g.guest_invite['lesson_id']}")
        return redirect("/admin" if g.user["role"] == "admin" else "/library")
    return redirect("/login")


@app.route("/sw.js")
def service_worker():
    """عامل خدمة يُنشأ من بصمة الملفات: لا يحتاج ملفًا يدويًا ولا تحديثًا عند كل نشر."""
    # صفحة landing غير مستخدمة حاليًا: لا نُحمّل خطها الكبير في الزيارة الأولى.
    precache_skip = {"vendor/tabler-icons.css", "vendor/tabler-icons.woff2"}
    precache = [static_url(name) for name in STATIC_FILES if name not in precache_skip]
    # أيقونات manifest تُطلب بلا معامل إصدار من المتصفح/Native install.
    precache += [
        "/static/manifest.json",
        "/static/icons/icon-192.png",
        "/static/icons/icon-512.png",
        "/static/icons/icon-maskable-512.png",
        "/static/icons/apple-touch-icon.png",
    ]
    offline = static_url("offline.html")
    script = """'use strict';
var CACHE = %s;
var PRECACHE = %s;
var OFFLINE = %s;

self.addEventListener('install', function (event) {
  event.waitUntil((async function () {
    var cache = await caches.open(CACHE);
    await Promise.all(PRECACHE.map(async function (url) {
      var response = await fetch(url, { cache: 'reload' });
      if (!response.ok) throw new Error('precache: ' + url);
      await cache.put(url, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.filter(function (key) {
      return key.indexOf('ib-static-') === 0 && key !== CACHE;
    }).map(function (key) { return caches.delete(key); }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // الفيديو/المنصات الخارجية خارج نطاقنا
  if (url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    // صفحات التطبيق خاصة بكل مستخدم: لا تُخزَّن، لكن تعمل كصفحة fallback عند انقطاع الاتصال.
    event.respondWith(fetch(req).catch(async function () {
      var cache = await caches.open(CACHE);
      return (await cache.match(OFFLINE)) || new Response(
        '<!doctype html><meta charset="utf-8"><title>Offline</title><p>Offline</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }));
    return;
  }

  if (url.pathname.indexOf('/static/') === 0) {
    event.respondWith((async function () {
      var cache = await caches.open(CACHE);
      var hit = await cache.match(req);
      if (hit) return hit;
      var response = await fetch(req);
      if (response.ok) await cache.put(req, response.clone());
      return response;
    })());
  }
  // بقية الطلبات (API/PDF/QR) تمر مباشرة إلى التطبيق دون تدخل.
});
""" % (json.dumps("ib-static-" + STATIC_VERSION),
       json.dumps(precache), json.dumps(offline))
    return Response(
        script,
        mimetype="application/javascript; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-store, max-age=0, must-revalidate",
            "Service-Worker-Allowed": "/",
        },
    )


# ───────────────────────────── حدّ محاولات الدخول ─────────────────────────────
_login_fails = defaultdict(list)
LOGIN_MAX_FAILS = 8          # محاولات فاشلة لنفس الحساب/البطاقة
LOGIN_MAX_FAILS_IP = 60      # حدّ أعلى لكل عنوان: طلاب السنتر يشتركون في عنوان واحد
LOGIN_WINDOW_SECONDS = 600   # خلال 10 دقائق


def _login_keys(identity):
    keys = [("ip:" + _client_ip(), LOGIN_MAX_FAILS_IP)]
    if identity:
        keys.append(("id:" + str(identity).strip().lower()[:80], LOGIN_MAX_FAILS))
    return keys


def login_throttled(identity):
    now = utcnow().timestamp()
    blocked = False
    for key, limit in _login_keys(identity):
        recent = [t for t in _login_fails[key] if now - t < LOGIN_WINDOW_SECONDS]
        _login_fails[key] = recent
        if len(recent) >= limit:
            blocked = True
    return blocked


def login_failed(identity):
    now = utcnow().timestamp()
    for key, _limit in _login_keys(identity):
        _login_fails[key].append(now)


@app.route("/login", methods=["GET", "POST"])
def login():
    if g.user:
        return redirect("/")
    login_type = (request.form.get("login_type") or request.args.get("type")
                  or request.args.get("login_type") or "online")
    if login_type not in STUDENT_TYPES:
        login_type = "online"
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        card_code = normalize_card_code(request.form.get("card_code"))
        via_card = bool(login_type == "center" and card_code)
        if login_throttled(username or card_code):
            flash("محاولات دخول كثيرة. انتظر 10 دقائق ثم حاول مرة أخرى.", "error")
            return render_template("auth/login.html", username=username, failed=True, login_type=login_type), 429
        if via_card:
            found = find_user_by_card(card_code)
            if found and found["card_revoked"]:
                found = None
            if not found:
                login_failed(card_code)
                return render_template("auth/login.html", username="", card_code=card_code,
                                       failed=True, card_failed=True, login_type=login_type)
        else:
            found = find_user_by_login(username)
            if not found or not check_password_hash(found["password_hash"], password):
                login_failed(username)
                return render_template("auth/login.html", username=username, failed=True,
                                       login_type=login_type)
        # تبويب «سنتر» لا يقبل حسابًا مسجلًا كأونلاين والعكس — يمنع الخلط بين النوعين.
        # البطاقة مستثناة: حيازتها وسيلة دخول مباشرة، ويمكن أن تتغير دراسة الطالب بعد الطباعة.
        if found["role"] == "student" and not via_card and found["student_type"] != login_type:
            return render_template("auth/login.html", username=username, login_type=login_type,
                                   type_mismatch=True, actual_type=found["student_type"])
        if not found["is_active"]:
            return render_template("auth/login.html", username=username, failed=False,
                                   pending=not found["approved"], disabled=bool(found["approved"]),
                                   login_type=login_type)
        if found["role"] == "student" and found["session_token"] and not via_card:
            seen = parse_dt(found["last_seen_at"])
            if seen and utcnow() - seen < timedelta(minutes=SESSION_IDLE_MINUTES):
                # الحساب مفتوح الآن على جهاز نشط: يُمنع الدخول من جهاز ثانٍ
                return render_template("auth/login.html", username=username, busy=True,
                                       idle_minutes=SESSION_IDLE_MINUTES, login_type=login_type), 403
        session.clear()
        session.permanent = True
        session["uid"] = found["id"]
        if found["role"] == "student":
            token = secrets.token_urlsafe(16)
            run("update users set session_token=?, last_seen_at=? where id=?", (token, now_str(), found["id"]))
            session["tok"] = token
        run(
            "insert into login_logs(user_id, logged_in_at, device, ip) values(?,?,?,?)",
            (found["id"], now_str(), (request.user_agent.string or "جهاز غير معروف")[:180],
             (request.headers.get("X-Forwarded-For") or request.remote_addr or "")[:64]),
        )
        target = request.args.get("next")
        if not target or not target.startswith("/") or target.startswith(("//", "/\\")):
            target = "/admin" if found["role"] == "admin" else "/library"
        if via_card:
            flash(f"أهلًا {found['name']} — تم الدخول ببطاقة السنتر.", "success")
        return redirect(target)
    return render_template("auth/login.html", username="", login_type=login_type,
                           card_code=normalize_card_code(request.args.get("card")))


@app.route("/k/<code>")
def card_login(code):
    """دخول مباشر بمسح QR بطاقة الطالب (تُطبع وتُوزع في السنتر)."""
    found = find_user_by_card(code)
    if not found or found["card_revoked"]:
        flash("هذه البطاقة غير معروفة أو أُلغيت. تواصل مع المعلم.", "error")
        return redirect("/login?type=center")
    if not found["is_active"]:
        flash("حساب هذه البطاقة بانتظار موافقة المعلم أو أنه معطّل.", "error")
        return redirect("/login?type=center")
    session.clear()
    session.permanent = True
    session["uid"] = found["id"]
    if found["role"] == "student":
        token = secrets.token_urlsafe(16)
        run("update users set session_token=?, last_seen_at=? where id=?", (token, now_str(), found["id"]))
        session["tok"] = token
    run(
        "insert into login_logs(user_id, logged_in_at, device, ip) values(?,?,?,?)",
        (found["id"], now_str(), "بطاقة طالب (QR)"[:180],
         (request.headers.get("X-Forwarded-For") or request.remote_addr or "")[:64]),
    )
    flash(f"أهلًا {found['name']} — تم الدخول ببطاقة الطالب.", "success")
    return redirect("/admin" if found["role"] == "admin" else "/library")


@app.route("/register", methods=["GET", "POST"])
def register():
    if g.user:
        return redirect("/")
    stages = rows("select * from stages order by sort, id")
    if request.method == "POST":
        data, error = read_student_form()
        if not error:
            try:
                insert_student(data, approved=False)
            except sqlite3.IntegrityError:
                error = "رقم هاتف الطالب مسجّل بالفعل."
        if error:
            flash(error, "error")
            return render_template("auth/register.html", stages=stages, form=data)
        flash("تم استلام طلبك. بعد موافقة المعلم يُفعّل حسابك وتُرسل كلمة سر ولي الأمر على واتساب.", "success")
        return redirect("/login")
    return render_template("auth/register.html", stages=stages, form={})


@app.route("/logout")
def logout():
    if g.user and g.user["role"] == "student" and not g.real_admin and session.get("tok") == g.user["session_token"]:
        run("update users set session_token=null, last_seen_at=null where id=?", (g.user["id"],))
    session.clear()
    return redirect("/login")


# ───────────────────────────── دعوات المشاهدة (رابط/QR لحلقة واحدة، مرة واحدة) ─────────────────────────────
_invite_fails = defaultdict(list)


def _client_ip():
    return (request.headers.get("X-Forwarded-For", "").split(",")[0].strip() or request.remote_addr or "?")[:64]


def invite_throttled():
    """10 محاولات كود خاطئة كل 10 دقائق لكل عنوان — يمنع تخمين الأكواد."""
    now = utcnow().timestamp()
    recent = [t for t in _invite_fails[_client_ip()] if now - t < 600]
    _invite_fails[_client_ip()] = recent
    return len(recent) >= 10


def invite_fail():
    _invite_fails[_client_ip()].append(utcnow().timestamp())


def normalize_code(value):
    return re.sub(r"[^A-Za-z0-9]", "", value or "").upper()


def new_invite_code():
    while True:
        code = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(10))
        if any(c.isdigit() for c in code) and any(c.isalpha() for c in code) \
                and not row("select 1 from invites where code=?", (code,)):
            return code


def invite_url(code):
    return f"{PUBLIC_URL or request.host_url.rstrip('/')}/i/{code}"


def get_invite(code):
    return row(
        """select i.*, l.title lesson_title, l.description lesson_desc, l.duration, l.stage_id,
                  u.title unit_title, u.color1, u.color2, u.icon unit_icon
           from invites i join lessons l on l.id=i.lesson_id join units u on u.id=l.unit_id
           where i.code=?""",
        (code,),
    )


@app.route("/invite", methods=["POST"])
def invite_lookup():
    """خانة «لدي كود دعوة» في صفحة الدخول."""
    if invite_throttled():
        flash("محاولات كثيرة. انتظر بضع دقائق ثم حاول مجددًا.", "error")
        return redirect("/login")
    code = normalize_code(request.form.get("code"))
    if len(code) == 10 and row("select 1 from invites where code=?", (code,)):
        return redirect(f"/i/{code}")
    invite_fail()
    flash("كود الدعوة غير صحيح. تأكد من الأحرف والأرقام العشرة.", "error")
    return redirect("/login")


@app.route("/i/<code>", methods=["GET", "POST"])
def invite_page(code):
    code = normalize_code(code)
    if invite_throttled():
        return render_template("auth/invite.html", state="throttled", invite=None), 429
    invite = get_invite(code) if len(code) == 10 else None
    if not invite:
        invite_fail()
        return render_template("auth/invite.html", state="invalid", invite=None), 404
    # الضيف نفسه يعود لرابطه: يكمل المشاهدة
    if g.user and g.user["role"] == "guest" and invite["used_by"] == g.user["id"]:
        return redirect(f"/lesson/{invite['lesson_id']}")
    if g.user:
        return render_template("auth/invite.html", state="loggedin", invite=invite)
    if invite["revoked"]:
        return render_template("auth/invite.html", state="revoked", invite=invite)
    if invite["used_at"]:
        return render_template("auth/invite.html", state="used", invite=invite)

    if request.method == "POST":
        name = re.sub(r"\s+", " ", request.form.get("name", "")).strip()
        if len(name) < 2 or len(name) > 60:
            flash("اكتب اسمك (من حرفين إلى 60 حرفًا).", "error")
            return render_template("auth/invite.html", state="form", invite=invite, name=name)
        conn = db()
        # استهلاك الكود ذرّيًا: أول من يصل فقط يفوز، وأي طلب متزامن آخر يفشل
        claimed = conn.execute(
            "update invites set used_at=? where id=? and used_at is null and revoked=0",
            (now_str(), invite["id"]),
        ).rowcount
        if claimed != 1:
            conn.rollback()
            return render_template("auth/invite.html", state="used", invite=invite)
        uid = conn.execute(
            "insert into users(name, username, password_hash, role, stage_id, avatar, approved) values(?,?,?,?,?,?,1)",
            (name, f"guest-{code.lower()}", generate_password_hash(secrets.token_hex(16)),
             "guest", invite["stage_id"], "emerald"),
        ).lastrowid
        conn.execute("update invites set used_by=? where id=?", (uid, invite["id"]))
        conn.commit()
        session.clear()
        session.permanent = True
        session["uid"] = uid
        return redirect(f"/lesson/{invite['lesson_id']}")
    return render_template("auth/invite.html", state="form", invite=invite, name="")


# ───────────────────────────── الطالب: المكتبة ─────────────────────────────
@app.route("/library")
@student_required
def library():
    stage = row("select * from stages where id=?", (g.user["stage_id"],))
    if not stage:
        flash("لم يتم تعيين مرحلة لحسابك بعد. تواصل مع الإدارة.", "error")
        return redirect("/logout")
    lessons = stage_lessons(stage["id"])
    watches = {w["lesson_id"]: w for w in rows("select * from watch_logs where user_id=?", (g.user["id"],))}
    for lesson in lessons:
        lesson["progress"] = lesson_progress(lesson, watches.get(lesson["id"]))
        lesson["watch"] = watches.get(lesson["id"])

    shelves = []
    index = {}
    for lesson in lessons:
        if lesson["unit_id"] not in index:
            index[lesson["unit_id"]] = {
                "id": lesson["unit_id"], "title": lesson["unit_title"], "subtitle": lesson["unit_subtitle"],
                "color1": lesson["color1"], "color2": lesson["color2"], "icon": lesson["unit_icon"], "lessons": [],
            }
            shelves.append(index[lesson["unit_id"]])
        index[lesson["unit_id"]]["lessons"].append(lesson)

    continue_items = [l for l in lessons if l.get("watch") and not l["watch"]["completed"]]
    continue_items.sort(key=lambda x: x["watch"]["updated_at"], reverse=True)
    continue_items = continue_items[:6]

    stats = student_stats(g.user["id"])
    series = weekly_series(g.user["id"], 7)
    week_seconds = sum(point["seconds"] for point in series)
    return render_template(
        "student/library.html", stage=stage, shelves=shelves, lessons=lessons,
        continue_items=continue_items, stats=stats, week_seconds=week_seconds,
        series=series,
    )


# ───────────────────────────── الطالب: الدرس والمشاهدة ─────────────────────────────
@app.route("/lesson/<int:lesson_id>")
def lesson(lesson_id):
    if not g.user:
        return redirect(url_for("login", next=request.path))
    if g.user["role"] not in ("admin", "student", "guest"):
        return redirect("/")
    # المعلم يعاين الدرس مباشرة (حتى لو غير منشور) دون الخروج إلى لوحة التحكم
    admin_view = g.user["role"] == "admin"
    is_guest = g.user["role"] == "guest"
    if is_guest and lesson_id != g.guest_invite["lesson_id"]:
        abort(404)
    found = row(
        """select l.*, u.title unit_title, u.subtitle unit_subtitle, u.color1, u.color2,
                  u.icon unit_icon, u.sort unit_sort
           from lessons l join units u on u.id=l.unit_id where l.id=?""",
        (lesson_id,),
    )
    if not found:
        abort(404)
    if not admin_view and not is_guest and (not found["is_published"] or found["stage_id"] != g.user["stage_id"]):
        abort(404)
    stage_id = found["stage_id"] if (admin_view or is_guest) else g.user["stage_id"]
    watch = None if admin_view else row("select * from watch_logs where user_id=? and lesson_id=?", (g.user["id"], lesson_id))
    if is_guest:
        all_lessons, attachments = [], []
    else:
        all_lessons = stage_lessons(stage_id, include_hidden=admin_view)
        attachments = rows("select * from pdfs where stage_id=? order by id limit 4", (stage_id,))
    ids = [l["id"] for l in all_lessons]
    idx = ids.index(lesson_id) if lesson_id in ids else 0
    prev_lesson = all_lessons[idx - 1] if idx > 0 else None
    next_lesson = all_lessons[idx + 1] if idx + 1 < len(all_lessons) else None
    percent = lesson_progress(found, watch)
    points = [p.strip() for p in (found["description"] or "").replace("،", ",").split(",") if p.strip()]
    return render_template(
        "student/lesson.html", lesson=found, watch=watch, source=video_source(found["video_url"]),
        prev_lesson=prev_lesson, next_lesson=next_lesson, attachments=attachments,
        percent=percent, points=points, duration=found["duration"],
        video_cover=get_setting("video_cover", ""),
    )


@app.route("/api/lesson/<int:lesson_id>/source", methods=["POST"])
def api_lesson_source(lesson_id):
    """رابط الفيديو لا يُكتب في HTML الصفحة؛ يُسلَّم هنا بعد التحقق من الجلسة والصلاحية."""
    if not g.user or g.user["role"] not in ("admin", "student", "guest"):
        return jsonify(ok=False), 401
    if g.user["role"] == "guest" and lesson_id != g.guest_invite["lesson_id"]:
        return jsonify(ok=False), 404
    found = row("select * from lessons where id=?", (lesson_id,))
    if not found:
        return jsonify(ok=False), 404
    if g.user["role"] == "student" and (not found["is_published"] or found["stage_id"] != g.user["stage_id"]):
        return jsonify(ok=False), 404
    resp = jsonify(ok=True, src=video_source(found["video_url"])["src"])
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/api/watch", methods=["POST"])
@api_student_required
def api_watch():
    if preview_block():
        return jsonify(ok=False, error="معاينة فقط"), 403
    data = request.get_json(silent=True) or {}
    try:
        lesson_id = int(data.get("lesson_id", 0))
        position = max(0, int(data.get("position", 0)))
        delta = max(0, min(int(data.get("delta", 0)), 120))
        completed = 1 if data.get("completed") else 0
    except (TypeError, ValueError):
        return jsonify(ok=False, error="bad_request"), 400
    if g.user["role"] == "guest" and lesson_id != g.guest_invite["lesson_id"]:
        return jsonify(ok=False), 403
    found = row("select * from lessons where id=? and stage_id=?", (lesson_id, g.user["stage_id"]))
    if not found:
        return jsonify(ok=False), 404
    existing = row("select * from watch_logs where user_id=? and lesson_id=?", (g.user["id"], lesson_id))

    # عملية كتابة واحدة فقط: تحديث/إدراج + watch_days في نفس الـ COMMIT، بلا SELECT أخير.
    conn = db()
    if existing:
        total_seconds = existing["seconds"] + delta
        done = max(existing["completed"], completed)
        conn.execute(
            "update watch_logs set seconds=?, last_position=?, completed=?, updated_at=? where user_id=? and lesson_id=?",
            (total_seconds, position, done, now_str(), g.user["id"], lesson_id),
        )
    else:
        total_seconds = delta
        done = completed
        conn.execute(
            "insert into watch_logs(user_id, lesson_id, seconds, last_position, completed, updated_at) values(?,?,?,?,?,?)",
            (g.user["id"], lesson_id, delta, position, completed, now_str()),
        )
    if delta:
        conn.execute(
            """insert into watch_days(user_id, lesson_id, day, seconds) values(?,?,?,?)
               on conflict(user_id, lesson_id, day) do update set seconds=seconds+excluded.seconds""",
            (g.user["id"], lesson_id, utcnow().strftime("%Y-%m-%d"), delta),
        )
    conn.commit()
    percent = 100 if done else min(99, round(position / max(1, found["duration"]) * 100))
    return jsonify(ok=True, percent=percent, completed=bool(done), seconds=total_seconds)


@app.route("/api/complete", methods=["POST"])
@api_student_required
def api_complete():
    if preview_block():
        return jsonify(ok=False, error="معاينة فقط"), 403
    data = request.get_json(silent=True) or {}
    lesson_id = int(data.get("lesson_id", 0))
    if g.user["role"] == "guest" and lesson_id != g.guest_invite["lesson_id"]:
        return jsonify(ok=False), 403
    found = row("select * from lessons where id=? and stage_id=?", (lesson_id, g.user["stage_id"]))
    if not found:
        return jsonify(ok=False), 404
    existing = row("select * from watch_logs where user_id=? and lesson_id=?", (g.user["id"], lesson_id))
    if existing:
        run("update watch_logs set completed=1, last_position=?, updated_at=? where user_id=? and lesson_id=?",
            (found["duration"], now_str(), g.user["id"], lesson_id))
    else:
        run("insert into watch_logs(user_id, lesson_id, seconds, last_position, completed, updated_at) values(?,?,?,?,1,?)",
            (g.user["id"], lesson_id, found["duration"], found["duration"], now_str()))
    return jsonify(ok=True)


# ───────────────────────────── الطالب: الملفات ─────────────────────────────
@app.route("/pdfs")
@student_required
def pdfs():
    items = rows(
        """select p.*, u.title unit_title, u.color1, u.color2, u.icon unit_icon
           from pdfs p left join units u on u.id=p.unit_id
           where p.stage_id=? order by p.id desc""",
        (g.user["stage_id"],),
    )
    return render_template("student/pdfs.html", items=items, stage=row("select * from stages where id=?", (g.user["stage_id"],)))


@app.route("/pdf/<int:pdf_id>")
@login_required()
def pdf_file(pdf_id):
    found = row("select * from pdfs where id=?", (pdf_id,))
    if not found:
        abort(404)
    if not is_admin() and (g.user["role"] != "student" or found["stage_id"] != g.user["stage_id"]):
        abort(404)
    download = bool(request.args.get("dl")) and bool(found["allow_download"])
    if found["drive_url"]:
        # لا يمر ملف PDF عبر Flask: تحويل مباشر إلى معاينة/تحميل Google Drive.
        target = drive_download_url(found["drive_url"]) if download else drive_preview_url(found["drive_url"])
        if not target:
            abort(404)
        return redirect(target, code=302)
    path = os.path.join(PDF_DIR, found["file_path"])
    if not os.path.exists(path):
        abort(404)
    return send_file(path, mimetype="application/pdf", as_attachment=download,
                     download_name=f"{found['title']}.pdf", max_age=0)


# ───────────────────────────── الطالب: الاختبارات ─────────────────────────────
def exam_with_totals(stage_id):
    return rows(
        """select e.*, u.title unit_title, u.color1, u.color2, u.icon unit_icon,
                  (select count(*) from questions q where q.exam_id=e.id) qcount,
                  (select coalesce(sum(points),0) from questions q where q.exam_id=e.id) total
           from exams e left join units u on u.id=e.unit_id
           where e.stage_id=? and e.is_published=1 order by e.id desc""",
        (stage_id,),
    )


@app.route("/exams")
@student_required
def exams():
    items = exam_with_totals(g.user["stage_id"])
    attempts = rows("select * from attempts where user_id=? order by id desc", (g.user["id"],))
    by_exam = {}
    for attempt in attempts:
        by_exam.setdefault(attempt["exam_id"], []).append(attempt)
    for item in items:
        item["attempts_list"] = by_exam.get(item["id"], [])
        item["last"] = item["attempts_list"][0] if item["attempts_list"] else None
        item["used"] = len([a for a in item["attempts_list"] if a["status"] != "in_progress"])
        item["can_start"] = item["used"] < item["max_attempts"]
        item["in_progress"] = next((a for a in item["attempts_list"] if a["status"] == "in_progress"), None)
    stats = student_stats(g.user["id"])
    return render_template("student/exams.html", exams=items, stats=stats)


@app.route("/exam/<int:exam_id>/start", methods=["POST"])
@student_required
def exam_start(exam_id):
    if preview_block():
        abort(403)
    exam = row("select * from exams where id=? and is_published=1", (exam_id,))
    if not exam or exam["stage_id"] != g.user["stage_id"]:
        abort(404)
    existing = row("select * from attempts where exam_id=? and user_id=? and status='in_progress'", (exam_id, g.user["id"]))
    if existing:
        return redirect(f"/attempt/{existing['id']}")
    used = row("select count(*) c from attempts where exam_id=? and user_id=? and status!='in_progress'", (exam_id, g.user["id"]))["c"]
    if used >= exam["max_attempts"]:
        flash("لقد استنفدت عدد المحاولات المسموح بها لهذا الاختبار.", "error")
        return redirect("/exams")
    total = row("select coalesce(sum(points),0) t from questions where exam_id=?", (exam_id,))["t"]
    attempt_id = run(
        "insert into attempts(exam_id, user_id, started_at, total, status, answers) values(?,?,?,?,'in_progress','{}')",
        (exam_id, g.user["id"], now_str(), total),
    )
    return redirect(f"/attempt/{attempt_id}")


def load_attempt(attempt_id, user_id=None):
    sql = """select a.*, e.title exam_title, e.duration_min, e.pass_score, e.stage_id, e.unit_id,
                    u.name student_name, u.avatar student_avatar
             from attempts a join exams e on e.id=a.exam_id join users u on u.id=a.user_id
             where a.id=?"""
    args = [attempt_id]
    if user_id is not None:
        sql += " and a.user_id=?"
        args.append(user_id)
    return row(sql, tuple(args))


def attempt_questions(exam_id):
    items = rows("select * from questions where exam_id=? order by sort, id", (exam_id,))
    for item in items:
        try:
            item["options_list"] = json.loads(item["options"] or "[]")
        except ValueError:
            item["options_list"] = []
        try:
            item["correct_list"] = json.loads(item["correct"] or "[]")
        except ValueError:
            item["correct_list"] = []
    return items


def grade_attempt(attempt, exam, questions, answers):
    total = sum(float(q["points"] or 0) for q in questions) or 1
    score = 0.0
    needs_manual = False
    detail = {}
    for q in questions:
        answer = answers.get(str(q["id"]))
        auto = 0.0
        is_correct = False
        if q["kind"] == "mcq":
            given = answer if isinstance(answer, list) else ([] if answer in (None, "") else [answer])
            correct = set(str(x) for x in q["correct_list"])
            given_set = set(str(x) for x in given)
            is_correct = bool(correct) and given_set == correct
            auto = float(q["points"]) if is_correct else 0.0
        elif q["kind"] == "truefalse":
            given = str(answer or "").lower()
            correct = str((q["correct_list"] or [""])[0]).lower()
            is_correct = given == correct
            auto = float(q["points"]) if is_correct else 0.0
        elif q["kind"] == "short":
            given = normalize(answer)
            accepted = [normalize(x) for x in q["correct_list"]]
            is_correct = bool(given) and given in accepted
            auto = float(q["points"]) if is_correct else 0.0
        else:
            needs_manual = True
            auto = 0.0
        detail[str(q["id"])] = {"answer": answer, "score": auto, "auto": auto, "correct": is_correct}
        score += auto
    status = "pending" if needs_manual else "graded"
    run(
        "update attempts set submitted_at=?, score=?, total=?, status=?, answers=? where id=?",
        (now_str(), round(score, 2), round(total, 2), status, json.dumps(detail, ensure_ascii=False), attempt["id"]),
    )


@app.route("/attempt/<int:attempt_id>")
@student_required
def attempt_page(attempt_id):
    attempt = load_attempt(attempt_id, g.user["id"])
    if not attempt:
        abort(404)
    if attempt["status"] != "in_progress":
        return redirect(f"/result/{attempt_id}")
    exam = row("select * from exams where id=?", (attempt["exam_id"],))
    questions = attempt_questions(attempt["exam_id"])
    started = parse_dt(attempt["started_at"])
    elapsed = (utcnow() - started).total_seconds() if started else 0
    remaining = max(0, exam["duration_min"] * 60 - int(elapsed))
    if remaining <= 0:
        grade_attempt(attempt, exam, questions, {})
        return redirect(f"/result/{attempt_id}")
    answers = {}
    try:
        answers = json.loads(attempt["answers"] or "{}")
    except ValueError:
        pass
    for question in questions:
        saved = answers.get(str(question["id"]))
        if question["kind"] == "mcq":
            if isinstance(saved, list):
                question["saved"] = [str(x) for x in saved]
            elif saved not in (None, ""):
                question["saved"] = [str(saved)]
            else:
                question["saved"] = []
        else:
            question["saved"] = "" if saved is None else str(saved)
    return render_template(
        "student/exam.html", attempt=attempt, exam=exam, questions=questions,
        remaining=remaining, answers=answers, letters=LETTERS,
    )


@app.route("/api/attempt/<int:attempt_id>/submit", methods=["POST"])
@student_required
def attempt_submit(attempt_id):
    if preview_block():
        return jsonify(ok=False, error="معاينة فقط"), 403
    attempt = load_attempt(attempt_id, g.user["id"])
    if not attempt:
        return jsonify(ok=False), 404
    if attempt["status"] != "in_progress":
        return jsonify(ok=True, redirect=f"/result/{attempt_id}")
    data = request.get_json(silent=True) or {}
    answers = data.get("answers") or {}
    exam = row("select * from exams where id=?", (attempt["exam_id"],))
    questions = attempt_questions(attempt["exam_id"])
    grade_attempt(attempt, exam, questions, answers)
    return jsonify(ok=True, redirect=f"/result/{attempt_id}")


def answer_text(question, value):
    if value is None or value == [] or value == "":
        return "لم تُجب"
    if question["kind"] == "mcq":
        values = value if isinstance(value, list) else [value]
        picked = []
        for item in values:
            try:
                picked.append(question["options_list"][int(item)])
            except (ValueError, IndexError, TypeError):
                continue
        return "، ".join(picked) or "إجابة غير معروفة"
    if question["kind"] == "truefalse":
        return "صح" if str(value).lower() == "true" else "خطأ"
    return str(value)


@app.route("/result/<int:attempt_id>")
@student_required
def result(attempt_id):
    attempt = load_attempt(attempt_id, g.user["id"])
    if not attempt or attempt["status"] == "in_progress":
        abort(404)
    exam = row("select * from exams where id=?", (attempt["exam_id"],))
    questions = attempt_questions(attempt["exam_id"])
    try:
        detail = json.loads(attempt["answers"] or "{}")
    except ValueError:
        detail = {}
    review = []
    for question in questions:
        entry = detail.get(str(question["id"])) or {}
        if not isinstance(entry, dict):
            entry = {"answer": entry, "score": 0, "correct": False}
        if attempt["status"] == "pending" and question["kind"] == "essay":
            state = "wait"
        elif entry.get("correct"):
            state = "ok"
        else:
            state = "bad"
        review.append({
            "q": question,
            "entry": entry,
            "your": answer_text(question, entry.get("answer")),
            "correct_text": answer_text(question, question["correct_list"]),
            "state": state,
        })
    percent = round(attempt["score"] / max(1, attempt["total"]) * 100)
    passed = percent >= (exam["pass_score"] or 60)
    return render_template(
        "student/result.html", attempt=attempt, exam=exam, questions=questions,
        detail=detail, percent=percent, passed=passed, letters=LETTERS, review=review,
    )


# ───────────────────────────── الطالب: الحساب وولي الأمر ─────────────────────────────
@app.route("/profile")
@student_required
def profile():
    stats = student_stats(g.user["id"])
    stage = row("select * from stages where id=?", (g.user["stage_id"],))
    units = rows("select * from units where stage_id=? order by sort, id", (g.user["stage_id"],))
    watches = {w["lesson_id"]: w for w in rows("select * from watch_logs where user_id=?", (g.user["id"],))}
    for unit in units:
        lessons = rows("select * from lessons where unit_id=? and is_published=1 order by sort, id", (unit["id"],))
        unit["total_lessons"] = len(lessons)
        unit["done_lessons"] = sum(1 for l in lessons if (watches.get(l["id"]) or {}).get("completed"))
        unit["percent"] = round(unit["done_lessons"] / max(1, len(lessons)) * 100)
    exams_rows = rows(
        """select a.*, e.title from attempts a join exams e on e.id=a.exam_id
           where a.user_id=? and a.status!='in_progress' order by a.id desc limit 5""",
        (g.user["id"],),
    )
    parent = row("select * from parent_access where student_id=?", (g.user["id"],))
    return render_template(
        "student/profile.html", stats=stats, stage=stage, units=units,
        exams_rows=exams_rows, parent=parent, series=weekly_series(g.user["id"], 7),
    )


@app.route("/parent", methods=["GET"])
@student_required
def parent():
    access = row("select * from parent_access where student_id=?", (g.user["id"],))
    unlocked = session.get("parent_until", 0) > utcnow().timestamp() and session.get("parent_uid") == g.user["id"]
    if not access:
        return render_template("parent/gate.html", no_access=True)
    if unlocked:
        return parent_dashboard(access)
    return render_template("parent/gate.html", no_access=False)


def parent_dashboard(access):
    uid = g.user["id"]
    stats = student_stats(uid)
    series = weekly_series(uid, 7)
    week_seconds = sum(p["seconds"] for p in series)
    lessons = rows(
        """select l.*, u.title unit_title, w.last_position, w.completed, w.updated_at, w.seconds
           from watch_logs w join lessons l on l.id=w.lesson_id join units u on u.id=l.unit_id
           where w.user_id=? order by w.updated_at desc limit 12""",
        (uid,),
    )
    for lesson in lessons:
        lesson["progress"] = lesson_progress(lesson, lesson)
    attempts = rows(
        """select a.*, e.title, e.pass_score from attempts a join exams e on e.id=a.exam_id
           where a.user_id=? and a.status!='in_progress' order by a.id desc limit 6""",
        (uid,),
    )
    stage = row("select * from stages where id=?", (g.user["stage_id"],))
    units = rows("select * from units where stage_id=? order by sort, id", (g.user["stage_id"],))
    watches = {w["lesson_id"]: w for w in rows("select * from watch_logs where user_id=?", (uid,))}
    for unit in units:
        lessons_rows = rows("select id from lessons where unit_id=? and is_published=1", (unit["id"],))
        unit["percent"] = round(sum(1 for l in lessons_rows if (watches.get(l["id"]) or {}).get("completed")) / max(1, len(lessons_rows)) * 100)
    today_minutes = next((p["seconds"] for p in series if p["day"] == utcnow().strftime("%Y-%m-%d")), 0) // 60
    return render_template(
        "parent/dashboard.html", stats=stats, series=series, week_seconds=week_seconds,
        lessons=lessons, attempts=attempts, stage=stage, units=units, access=access,
        today_minutes=today_minutes, student=g.user,
    )


@app.route("/parent/unlock", methods=["POST"])
@student_required
def parent_unlock():
    access = row("select * from parent_access where student_id=?", (g.user["id"],))
    if not access:
        abort(404)
    if access["locked_until"] and (parse_dt(access["locked_until"]) or utcnow()) > utcnow():
        flash("تم إغلاق الدخول مؤقتًا بسبب كثرة المحاولات. حاول بعد 15 دقيقة.", "error")
        return redirect("/parent")
    if check_password_hash(access["parent_password_hash"], request.form.get("password", "")):
        session["parent_until"] = (utcnow() + timedelta(minutes=15)).timestamp()
        session["parent_uid"] = g.user["id"]
        run("update parent_access set failed_attempts=0, locked_until=null where student_id=?", (g.user["id"],))
        return redirect("/parent")
    failed = (access["failed_attempts"] or 0) + 1
    if failed >= 5:
        run("update parent_access set failed_attempts=0, locked_until=? where student_id=?",
            ((utcnow() + timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S"), g.user["id"]))
        flash("5 محاولات خاطئة. تم إغلاق الدخول 15 دقيقة.", "error")
    else:
        run("update parent_access set failed_attempts=? where student_id=?", (failed, g.user["id"]))
        flash(f"كلمة السر غير صحيحة. المحاولات المتبقية: {5 - failed}", "error")
    return redirect("/parent")


@app.route("/parent/lock", methods=["POST"])
@student_required
def parent_lock():
    session.pop("parent_until", None)
    session.pop("parent_uid", None)
    return redirect("/parent")


@app.route("/parent/password", methods=["POST"])
@student_required
def parent_password():
    if not (session.get("parent_until", 0) > utcnow().timestamp() and session.get("parent_uid") == g.user["id"]):
        abort(403)
    new_password = request.form.get("new_password", "").strip()
    if len(new_password) < 4:
        flash("كلمة السر يجب أن تكون 4 أحرف على الأقل.", "error")
    else:
        run("update parent_access set parent_password_hash=? where student_id=?",
            (generate_password_hash(new_password), g.user["id"]))
        flash("تم تحديث كلمة سر ولي الأمر.", "success")
    return redirect("/parent")


@app.route("/profile/password", methods=["POST"])
@student_required
def profile_password():
    current = request.form.get("current_password", "")
    new_password = request.form.get("new_password", "")
    if not check_password_hash(g.user["password_hash"], current):
        flash("كلمة السر الحالية غير صحيحة.", "error")
    elif len(new_password) < 4:
        flash("كلمة السر الجديدة قصيرة جدًا.", "error")
    else:
        run("update users set password_hash=? where id=?", (generate_password_hash(new_password), g.user["id"]))
        flash("تم تغيير كلمة السر بنجاح.", "success")
    return redirect("/profile")


# ───────────────────────────── البحث ─────────────────────────────
@app.route("/api/search")
def api_search():
    if not g.user or g.user["role"] == "guest":
        return jsonify(results=[])
    text = request.args.get("q", "").strip()
    if len(text) < 2:
        return jsonify(results=[])
    like = f"%{text}%"
    if g.user["role"] == "admin":
        found = rows(
            """select l.id, l.title, l.duration, u.title unit_title, u.color1, u.color2
               from lessons l join units u on u.id=l.unit_id
               where (l.title like ? or l.description like ? or u.title like ?)
               order by l.title limit 10""",
            (like, like, like),
        )
    else:
        found = rows(
            """select l.id, l.title, l.duration, u.title unit_title, u.color1, u.color2
               from lessons l join units u on u.id=l.unit_id
               where l.stage_id=? and l.is_published=1 and (l.title like ? or l.description like ? or u.title like ?)
               order by l.title limit 10""",
            (g.user["stage_id"], like, like, like),
        )
    for item in found:
        item["url"] = f"/lesson/{item['id']}" if g.user["role"] == "student" else "/admin/content"
    return jsonify(results=found)


# ───────────────────────────── الأدمن: الأساس ─────────────────────────────
@app.route("/admin")
@admin_required
def admin_dashboard():
    counts = {
        "students": row("select count(*) c from users where role='student'")["c"],
        "lessons": row("select count(*) c from lessons")["c"],
        "pdfs": row("select count(*) c from pdfs")["c"],
        "exams": row("select count(*) c from exams")["c"],
        "minutes": (row("select coalesce(sum(seconds),0) s from watch_logs")["s"] or 0) // 60,
        "active_today": row("select count(distinct user_id) c from login_logs where substr(logged_in_at,1,10)=?", (utcnow().strftime("%Y-%m-%d"),))["c"],
        "pending": row("select count(*) c from attempts where status='pending'")["c"],
        "pending_users": row("select count(*) c from users where role='student' and is_active=0")["c"],
    }
    series = []
    for i in range(13, -1, -1):
        day = (utcnow() - timedelta(days=i)).strftime("%Y-%m-%d")
        seconds = row("select coalesce(sum(seconds),0) s from watch_days where day=?", (day,))["s"]
        series.append({"day": day, "seconds": seconds, "label": str(parse_dt(day).day)})
    max_seconds = max([p["seconds"] for p in series] or [1]) or 1
    top_lessons = rows(
        """select l.id, l.title, u.title unit_title, u.color1, u.color2,
                  coalesce(sum(w.seconds),0) sec, count(w.user_id) watchers
           from lessons l join units u on u.id=l.unit_id
           left join watch_logs w on w.lesson_id=l.id
           group by l.id order by sec desc limit 5"""
    )
    recent = rows(
        """select l.*, u.name, u.avatar, u.stage_id from login_logs l
           join users u on u.id=l.user_id where u.role='student'
           order by l.id desc limit 6"""
    )
    pending_attempts = rows(
        """select a.*, e.title exam_title, u.name from attempts a
           join exams e on e.id=a.exam_id join users u on u.id=a.user_id
           where a.status='pending' order by a.id desc limit 4"""
    )
    return render_template(
        "admin/dashboard.html", counts=counts, series=series, max_seconds=max_seconds,
        top_lessons=top_lessons, recent=recent, pending_attempts=pending_attempts,
    )


@app.route("/admin/content")
@admin_required
def admin_content():
    stages = rows("select * from stages order by sort, id")
    units = rows(
        """select u.*, s.name stage_name,
                  (select count(*) from lessons l where l.unit_id=u.id) lesson_count
           from units u join stages s on s.id=u.stage_id order by s.sort, u.sort, u.id"""
    )
    lessons = rows(
        """select l.*, u.title unit_title, s.name stage_name, u.color1, u.color2
           from lessons l join units u on u.id=l.unit_id join stages s on s.id=l.stage_id
           order by s.sort, u.sort, l.sort, l.id"""
    )
    selected = next((s for s in stages if s["id"] == request.args.get("stage", type=int)), None)
    shown = [selected] if selected else stages
    ids = {s["id"] for s in shown}
    return render_template(
        "admin/content.html", stages=shown, all_stages=stages, selected=selected,
        units=[u for u in units if u["stage_id"] in ids], all_units=units,
        lessons=[l for l in lessons if l["stage_id"] in ids],
    )


def back_to_content():
    """يعيد المعلم إلى المحتوى مع الإبقاء على الصف المختار."""
    ref = urlsplit(request.referrer or "")
    stage = (parse_qs(ref.query).get("stage") or [""])[0]
    if ref.path == "/admin/content" and stage.isdigit():
        return redirect(f"/admin/content?stage={stage}")
    return redirect("/admin/content")


@app.route("/admin/stages", methods=["POST"])
@admin_required
def admin_stage_save():
    stage_id = request.form.get("id")
    name = request.form.get("name", "").strip()
    subtitle = request.form.get("subtitle", "").strip()
    accent = request.form.get("accent", "emerald")
    sort = int(request.form.get("sort") or 0)
    if not name:
        flash("اسم المرحلة مطلوب.", "error")
    elif stage_id:
        run("update stages set name=?, subtitle=?, accent=?, sort=? where id=?", (name, subtitle, accent, sort, stage_id))
        flash("تم تحديث المرحلة.", "success")
    else:
        run("insert into stages(name, subtitle, accent, sort) values(?,?,?,?)", (name, subtitle, accent, sort))
        flash("تمت إضافة المرحلة.", "success")
    return back_to_content()


@app.route("/admin/units", methods=["POST"])
@admin_required
def admin_unit_save():
    unit_id = request.form.get("id")
    stage_id = int(request.form.get("stage_id") or 0)
    title = request.form.get("title", "").strip()
    subtitle = request.form.get("subtitle", "").strip()
    color1 = request.form.get("color1", "#34D399")
    color2 = request.form.get("color2", "#065F46")
    icon = request.form.get("icon", "dna")
    sort = int(request.form.get("sort") or 0)
    if not title or not stage_id:
        flash("عنوان الوحدة والمرحلة مطلوبان.", "error")
    elif unit_id:
        run("update units set stage_id=?, title=?, subtitle=?, color1=?, color2=?, icon=?, sort=? where id=?",
            (stage_id, title, subtitle, color1, color2, icon, sort, unit_id))
        flash("تم تحديث الوحدة.", "success")
    else:
        run("insert into units(stage_id, title, subtitle, color1, color2, icon, sort) values(?,?,?,?,?,?,?)",
            (stage_id, title, subtitle, color1, color2, icon, sort))
        flash("تمت إضافة الوحدة.", "success")
    return back_to_content()


@app.route("/admin/lessons", methods=["POST"])
@admin_required
def admin_lesson_save():
    lesson_id = request.form.get("id")
    unit_id = int(request.form.get("unit_id") or 0)
    unit = row("select * from units where id=?", (unit_id,))
    if not unit:
        flash("اختر وحدة صحيحة.", "error")
        return back_to_content()
    title = request.form.get("title", "").strip()
    description = request.form.get("description", "").strip()
    video_url = request.form.get("video_url", "").strip()
    duration = int(request.form.get("duration_min") or 0) * 60 + int(request.form.get("duration_sec") or 0)
    sort = int(request.form.get("sort") or 0)
    published = 1 if request.form.get("is_published") else 0
    if not title:
        flash("عنوان الدرس مطلوب.", "error")
        return back_to_content()
    if lesson_id:
        run(
            """update lessons set unit_id=?, stage_id=?, title=?, description=?, video_url=?,
               duration=?, sort=?, is_published=? where id=?""",
            (unit_id, unit["stage_id"], title, description, video_url, duration, sort, published, lesson_id),
        )
        flash("تم تحديث الدرس.", "success")
    else:
        run(
            """insert into lessons(unit_id, stage_id, title, description, video_url, duration, sort, is_published)
               values(?,?,?,?,?,?,?,?)""",
            (unit_id, unit["stage_id"], title, description, video_url, duration, sort, published),
        )
        flash("تمت إضافة الدرس إلى المكتبة.", "success")
    return back_to_content()


@app.route("/admin/api/video-source")
@admin_required
def admin_video_source():
    """يحلّل رابط الفيديو (نوع المزوّد ورابط العرض) لتحديد مدته تلقائيًا من لوحة التحكم."""
    return jsonify(video_source(request.args.get("url", "")))


@app.route("/admin/lessons/<int:lesson_id>/delete", methods=["POST"])
@admin_required
def admin_lesson_delete(lesson_id):
    run("delete from lessons where id=?", (lesson_id,))
    flash("تم حذف الدرس.", "success")
    return back_to_content()


@app.route("/admin/lessons/<int:lesson_id>/toggle", methods=["POST"])
@admin_required
def admin_lesson_toggle(lesson_id):
    run("update lessons set is_published=1-is_published where id=?", (lesson_id,))
    return back_to_content()


@app.route("/admin/units/<int:unit_id>/delete", methods=["POST"])
@admin_required
def admin_unit_delete(unit_id):
    run("delete from units where id=?", (unit_id,))
    flash("تم حذف الوحدة وكل دروسها.", "success")
    return back_to_content()


# ───────────────────────────── الأدمن: ملفات PDF ─────────────────────────────
@app.route("/admin/files")
@admin_required
def admin_files():
    items = rows(
        """select p.*, s.name stage_name, u.title unit_title
           from pdfs p join stages s on s.id=p.stage_id left join units u on u.id=p.unit_id
           order by p.id desc"""
    )
    stages = rows("select * from stages order by sort, id")
    units = rows("select * from units order by stage_id, sort, id")
    return render_template("admin/files.html", items=items, stages=stages, units=units)


@app.route("/admin/files", methods=["POST"])
@admin_required
def admin_file_upload():
    uploaded = request.files.get("file")
    title = request.form.get("title", "").strip()
    stage_id = int(request.form.get("stage_id") or 0)
    unit_id = request.form.get("unit_id")
    unit_id = int(unit_id) if unit_id else None
    description = request.form.get("description", "").strip()
    allow = 1 if request.form.get("allow_download") else 0
    drive_url = request.form.get("drive_url", "").strip()
    drive_id = drive_file_id(drive_url)

    if drive_url and not drive_id:
        flash("رابط جوجل درايف غير صالح. انسخ رابط المشاركة من زر «مشاركة» في درايف.", "error")
        return redirect("/admin/files")
    if not title or not stage_id:
        flash("عنوان الملف والمرحلة مطلوبان.", "error")
        return redirect("/admin/files")
    if not drive_id and (not uploaded or not uploaded.filename.lower().endswith(".pdf")):
        flash("أضف رابط جوجل درايف أو اختر ملف PDF.", "error")
        return redirect("/admin/files")

    if drive_id:
        # الرابط فقط يُحفظ؛ لا يُرفع أي بايت إلى السيرفر.
        run(
            "insert into pdfs(stage_id, unit_id, title, description, file_path, drive_url, allow_download, size_kb) values(?,?,?,?,?,?,?,?)",
            (stage_id, unit_id, title, description, "", f"https://drive.google.com/file/d/{drive_id}/view", allow, 0),
        )
        flash("تمت إضافة رابط Google Drive إلى المكتبة.", "success")
        return redirect("/admin/files")

    rel = f"{uuid.uuid4().hex}.pdf"
    path = os.path.join(PDF_DIR, rel)
    uploaded.save(path)
    size_kb = max(1, os.path.getsize(path) // 1024)
    run(
        "insert into pdfs(stage_id, unit_id, title, description, file_path, allow_download, size_kb) values(?,?,?,?,?,?,?)",
        (stage_id, unit_id, title, description, rel, allow, size_kb),
    )
    flash("تم رفع الملف وإضافته للمكتبة.", "success")
    return redirect("/admin/files")


@app.route("/admin/files/<int:pdf_id>/delete", methods=["POST"])
@admin_required
def admin_file_delete(pdf_id):
    found = row("select * from pdfs where id=?", (pdf_id,))
    if found:
        if found["file_path"] and not found["drive_url"]:
            path = os.path.join(PDF_DIR, found["file_path"])
            if os.path.exists(path) and not found["file_path"].startswith("notes/"):
                os.remove(path)
        run("delete from pdfs where id=?", (pdf_id,))
        flash("تم حذف الملف.", "success")
    return redirect("/admin/files")


@app.route("/admin/files/<int:pdf_id>/toggle", methods=["POST"])
@admin_required
def admin_file_toggle(pdf_id):
    run("update pdfs set allow_download=1-allow_download where id=?", (pdf_id,))
    return redirect("/admin/files")


# ───────────────────────────── الأدمن: الاختبارات ─────────────────────────────
@app.route("/admin/exams")
@admin_required
def admin_exams():
    items = rows(
        """select e.*, s.name stage_name, u.title unit_title,
                  (select count(*) from questions q where q.exam_id=e.id) qcount,
                  (select coalesce(sum(points),0) from questions q where q.exam_id=e.id) total,
                  (select count(*) from attempts a where a.exam_id=e.id and a.status!='in_progress') attempts_count,
                  (select count(*) from attempts a where a.exam_id=e.id and a.status='pending') pending_count
           from exams e join stages s on s.id=e.stage_id left join units u on u.id=e.unit_id
           order by e.id desc"""
    )
    return render_template("admin/exams.html", exams=items)


def exam_form_context(exam=None):
    return {
        "exam": exam,
        "stages": rows("select * from stages order by sort, id"),
        "units": rows("select * from units order by stage_id, sort, id"),
        "questions": attempt_questions(exam["id"]) if exam else [],
    }


@app.route("/admin/exams/new")
@admin_required
def admin_exam_new():
    return render_template("admin/exam_edit.html", **exam_form_context())


@app.route("/admin/exams/<int:exam_id>/edit")
@admin_required
def admin_exam_edit(exam_id):
    exam = row("select * from exams where id=?", (exam_id,))
    if not exam:
        abort(404)
    return render_template("admin/exam_edit.html", **exam_form_context(exam))


@app.route("/admin/exams/save", methods=["POST"])
@admin_required
def admin_exam_save():
    exam_id = request.form.get("id")
    title = request.form.get("title", "").strip()
    stage_id = int(request.form.get("stage_id") or 0)
    unit_id = request.form.get("unit_id")
    unit_id = int(unit_id) if unit_id else None
    description = request.form.get("description", "").strip()
    duration = max(1, int(request.form.get("duration_min") or 15))
    max_attempts = max(1, int(request.form.get("max_attempts") or 1))
    pass_score = min(100, max(0, int(request.form.get("pass_score") or 60)))
    published = 1 if request.form.get("is_published") else 0
    if not title or not stage_id:
        flash("عنوان الاختبار والمرحلة مطلوبان.", "error")
        return redirect("/admin/exams")
    try:
        questions = json.loads(request.form.get("questions") or "[]")
    except ValueError:
        questions = []
    questions = [q for q in questions if str(q.get("text", "")).strip()]
    if not questions:
        flash("أضف سؤالًا واحدًا على الأقل.", "error")
        return redirect(request.referrer or "/admin/exams")
    if exam_id:
        run(
            """update exams set stage_id=?, unit_id=?, title=?, description=?, duration_min=?,
               max_attempts=?, pass_score=?, is_published=? where id=?""",
            (stage_id, unit_id, title, description, duration, max_attempts, pass_score, published, exam_id),
        )
        run("delete from questions where exam_id=?", (exam_id,))
        eid = int(exam_id)
    else:
        eid = run(
            """insert into exams(stage_id, unit_id, title, description, duration_min, max_attempts, pass_score, is_published)
               values(?,?,?,?,?,?,?,?)""",
            (stage_id, unit_id, title, description, duration, max_attempts, pass_score, published),
        )
    for i, q in enumerate(questions, 1):
        kind = q.get("kind") if q.get("kind") in KINDS else "mcq"
        options = [str(o) for o in (q.get("options") or [])]
        correct = q.get("correct") or []
        if kind == "truefalse":
            correct = [str(correct[0]) if isinstance(correct, list) and correct else str(correct)]
            options = []
        if kind == "mcq":
            correct = [str(c) for c in (correct if isinstance(correct, list) else [correct])]
        if kind in ("short", "essay"):
            if isinstance(correct, str):
                correct = [correct]
            correct = [str(c) for c in correct]
        run(
            "insert into questions(exam_id, kind, text, options, correct, points, sort, explanation) values(?,?,?,?,?,?,?,?)",
            (eid, kind, str(q.get("text", "")).strip(), json.dumps(options, ensure_ascii=False),
             json.dumps(correct, ensure_ascii=False), max(0.5, float(q.get("points") or 1)), i,
             str(q.get("explanation") or "").strip()),
        )
    flash("تم حفظ الاختبار بنجاح.", "success")
    return redirect("/admin/exams")


@app.route("/admin/exams/<int:exam_id>/delete", methods=["POST"])
@admin_required
def admin_exam_delete(exam_id):
    run("delete from exams where id=?", (exam_id,))
    flash("تم حذف الاختبار.", "success")
    return redirect("/admin/exams")


@app.route("/admin/exams/<int:exam_id>/toggle", methods=["POST"])
@admin_required
def admin_exam_toggle(exam_id):
    run("update exams set is_published=1-is_published where id=?", (exam_id,))
    return redirect("/admin/exams")


@app.route("/admin/attempts")
@admin_required
def admin_attempts():
    """نتائج الطلاب مجمّعة حسب الاختبار. البحث والتصفية تتم في المتصفح."""
    status = request.args.get("status", "")
    status = status if status in ("pending", "passed", "failed") else ""
    items = rows(
        """select a.*, e.title exam_title, e.pass_score, e.stage_id exam_stage, u.name, u.username,
                  u.phone, u.parent_phone, u.avatar, s.name stage_name
           from attempts a join exams e on e.id=a.exam_id join users u on u.id=a.user_id
           join stages s on s.id=e.stage_id where a.status!='in_progress' order by a.id"""
    )
    groups, numbers = {}, {}
    for item in items:
        key = (item["exam_id"], item["user_id"])
        numbers[key] = item["number"] = numbers.get(key, 0) + 1
        item["pct"] = round(item["score"] / item["total"] * 100) if item["total"] else 0
        if item["status"] == "pending":
            item["state"] = "pending"
        else:
            item["state"] = "passed" if item["pct"] >= item["pass_score"] else "failed"
        phones = [p for p in (item["phone"], item["parent_phone"]) if p]
        item["search_phones"] = " ".join(f"{p} {f_phone(p)}" for p in phones)
        group = groups.setdefault(item["exam_id"], {
            "id": item["exam_id"], "title": item["exam_title"], "stage_id": item["exam_stage"],
            "stage_name": item["stage_name"], "attempts": [],
        })
        group["attempts"].append(item)
    for group in groups.values():
        found = group["attempts"]
        graded = [a for a in found if a["state"] != "pending"]
        group["pending"] = len(found) - len(graded)
        group["students"] = len({a["user_id"] for a in found})
        group["average"] = round(sum(a["pct"] for a in graded) / len(graded)) if graded else None
        group["passed"] = sum(1 for a in graded if a["state"] == "passed")
        group["graded"] = len(graded)
        # ما ينتظر التصحيح أولًا، ثم الأحدث.
        found.sort(key=lambda a: (a["state"] != "pending", -a["id"]))
    ordered = sorted(groups.values(), key=lambda g_: (not g_["pending"], -max(a["id"] for a in g_["attempts"])))
    counts = {key: sum(1 for a in items if a["state"] == key) for key in ("pending", "passed", "failed")}
    return render_template("admin/attempts.html", groups=ordered, total=len(items), counts=counts,
                           status=status, stages=rows("select * from stages order by sort, id"))


@app.route("/admin/attempt/<int:attempt_id>", methods=["GET", "POST"])
@admin_required
def admin_attempt(attempt_id):
    attempt = load_attempt(attempt_id)
    if not attempt:
        abort(404)
    questions = attempt_questions(attempt["exam_id"])
    try:
        detail = json.loads(attempt["answers"] or "{}")
    except ValueError:
        detail = {}
    if request.method == "POST":
        total = sum(float(q["points"] or 0) for q in questions)
        score = 0.0
        for q in questions:
            key = str(q["id"])
            entry = detail.get(key, {"answer": detail.get(key, ""), "score": 0, "auto": 0, "correct": False})
            if isinstance(detail.get(key), dict):
                entry = detail[key]
            else:
                entry = {"answer": detail.get(key, ""), "score": 0, "auto": 0, "correct": False}
            if q["kind"] == "essay":
                try:
                    value = max(0.0, min(float(q["points"]), float(request.form.get(f"score_{q['id']}") or 0)))
                except ValueError:
                    value = 0.0
                entry["score"] = value
                entry["manual"] = True
            score += float(entry.get("score") or 0)
            detail[key] = entry
        feedback = request.form.get("feedback", "").strip()
        run("update attempts set score=?, total=?, status='graded', answers=?, feedback=? where id=?",
            (round(score, 2), round(total, 2), json.dumps(detail, ensure_ascii=False), feedback, attempt_id))
        flash("تم اعتماد التصحيح وإرسال النتيجة للطالب.", "success")
        return redirect("/admin/attempts")
    return render_template(
        "admin/attempt_review.html", attempt=attempt, questions=questions,
        detail=detail, letters=LETTERS,
    )


# ───────────────────────────── الأدمن: الطلاب ─────────────────────────────
def get_student(student_id):
    student = row("select * from users where id=? and role='student'", (student_id,))
    if not student:
        abort(404)
    return student


@app.route("/admin/students")
@admin_required
def admin_students():
    students = rows(
        """select u.*, s.name stage_name, p.parent_password_hash, p.wa_status, p.wa_sent_at, p.wa_error,
                  (select count(*) from login_logs l where l.user_id=u.id) logins,
                  (select max(logged_in_at) from login_logs l where l.user_id=u.id) last_login,
                  (select coalesce(sum(seconds),0) from watch_logs w where w.user_id=u.id) seconds,
                  (select count(*) from watch_logs w where w.user_id=u.id and completed=1) completed
           from users u left join stages s on s.id=u.stage_id
           left join parent_access p on p.student_id=u.id
           where u.role='student' order by u.approved, u.name"""
    )
    for student in students:
        student["minutes"] = (student["seconds"] or 0) // 60
        student["state"] = "pending" if not student["approved"] else ("active" if student["is_active"] else "off")
        phones = [p for p in (student["phone"], student["parent_phone"]) if p]
        student["search_phones"] = " ".join(f"{p} {f_phone(p)}" for p in phones)
    counts = {key: sum(1 for s in students if s["state"] == key) for key in ("pending", "active", "off")}
    type_counts = {key: sum(1 for s in students if s["student_type"] == key) for key in STUDENT_TYPES}
    return render_template(
        "admin/students.html", students=students, counts=counts, type_counts=type_counts,
        student_types=STUDENT_TYPES,
        stages=rows("select * from stages order by sort, id"),
        wa_manual=session.pop("wa_manual", None),
    )


@app.route("/admin/students", methods=["POST"])
@admin_required
def admin_student_create():
    data, error = read_student_form()
    if not error:
        try:
            uid = insert_student(data, approved=True)
        except sqlite3.IntegrityError:
            error = "رقم هاتف الطالب مسجّل بالفعل."
    if error:
        flash(error, "error")
        return redirect("/admin/students")
    flash("تم إنشاء حساب الطالب.", "success")
    issue_parent_password(get_student(uid))
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/edit", methods=["POST"])
@admin_required
def admin_student_edit(student_id):
    student = get_student(student_id)
    data, error = read_student_form(student_id, current=student)
    if error:
        flash(error, "error")
        return redirect("/admin/students")
    username = student["username"]
    if data["phone"] and username == student["phone"]:
        username = data["phone"]
    try:
        run("update users set name=?, username=?, phone=?, parent_phone=?, stage_id=?, student_type=? where id=?",
            (data["name"], username, data["phone"], data["parent_phone"], data["stage_id"],
             data["student_type"], student_id))
    except sqlite3.IntegrityError:
        flash("رقم هاتف الطالب مسجّل بالفعل.", "error")
        return redirect("/admin/students")
    if data["password"]:
        run("update users set password_hash=? where id=?", (generate_password_hash(data["password"]), student_id))
    flash("تم حفظ بيانات الطالب.", "success")
    # رقم ولي أمر جديد: نرسل له كلمة سر جديدة حتى لا تبقى الكلمة لدى الرقم القديم.
    if student["approved"] and data["parent_phone"] and data["parent_phone"] != student["parent_phone"]:
        issue_parent_password(get_student(student_id))
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/parent-password", methods=["POST"])
@admin_required
def admin_student_parent_password(student_id):
    student = get_student(student_id)
    if not student["approved"]:
        flash("اقبل الطلب أولًا.", "error")
    elif not student["parent_phone"]:
        flash("أضف رقم هاتف ولي الأمر من زر التعديل أولًا.", "error")
    else:
        issue_parent_password(student)
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/end-session", methods=["POST"])
@admin_required
def admin_student_end_session(student_id):
    if preview_block():
        return redirect("/admin/students")
    found = row("select name from users where id=? and role='student'", (student_id,))
    if not found:
        abort(404)
    run("update users set session_token=null, last_seen_at=null where id=?", (student_id,))
    flash(f"أُنهيت جلسات {found['name']}، ويمكنه الدخول الآن من أي جهاز.", "success")
    return redirect(request.referrer or "/admin/students")


@app.route("/admin/students/<int:student_id>/toggle", methods=["POST"])
@admin_required
def admin_student_toggle(student_id):
    run("update users set is_active=1-is_active where id=? and role='student' and approved=1", (student_id,))
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/approve", methods=["POST"])
@admin_required
def admin_student_approve(student_id):
    student = get_student(student_id)
    # التحديث المشروط يمنع إرسال رسالتين عند الضغط المزدوج.
    cur = db().execute("update users set is_active=1, approved=1 where id=? and approved=0", (student_id,))
    db().commit()
    if cur.rowcount:
        flash(f"تم قبول {student['name']}. يمكنه تسجيل الدخول الآن.", "success")
        if student["parent_phone"]:
            issue_parent_password(student)
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/reject", methods=["POST"])
@admin_required
def admin_student_reject(student_id):
    student = get_student(student_id)
    if not student["approved"]:
        run("delete from users where id=? and approved=0", (student_id,))
        flash(f"تم رفض طلب {student['name']} وحذفه.", "success")
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/delete", methods=["POST"])
@admin_required
def admin_student_delete(student_id):
    student = get_student(student_id)
    # الجداول المرتبطة (ولي الأمر، المشاهدة، الدخول، المحاولات) تُحذف تلقائيًا مع الحساب.
    run("delete from users where id=? and role='student'", (student_id,))
    flash(f"تم حذف الطالب {student['name']} وكل بياناته.", "success")
    return redirect("/admin/students")


@app.route("/admin/students/<int:student_id>/preview", methods=["POST"])
@admin_required
def admin_student_preview(student_id):
    student = row("select * from users where id=? and role='student' and is_active=1", (student_id,))
    if not student:
        flash("فعّل حساب الطالب أولًا لمعاينته.", "error")
        return redirect("/admin/students")
    session["preview_uid"] = student_id
    session.permanent = True
    flash("وضع المعاينة: تتصفح حساب " + student["name"], "success")
    return redirect("/library")


@app.route("/preview/exit", methods=["POST"])
def preview_exit():
    session.pop("preview_uid", None)
    return redirect(request.referrer or "/admin")


# ───────────────────────────── الأدمن: بطاقات الطلاب ─────────────────────────────
def _card_students(where="", args=()):
    return rows(
        f"""select u.*, s.name stage_name from users u
            left join stages s on s.id=u.stage_id
            where u.role='student' {where} order by u.name""",
        args,
    )


@app.route("/admin/cards")
@admin_required
def admin_cards():
    students = _card_students()
    for student in students:
        student["card_active"] = bool(student["card_code"]) and not student["card_revoked"]
    counts = {
        "all": len(students),
        "center": sum(1 for s in students if s["student_type"] == "center"),
        "online": sum(1 for s in students if s["student_type"] == "online"),
    }
    return render_template(
        "admin/cards.html", students=students, counts=counts,
        stages=rows("select * from stages order by sort, id"),
        focus=request.args.get("student", type=int),
    )


@app.route("/admin/cards/bulk", methods=["POST"])
@admin_required
def admin_cards_bulk():
    if preview_block():
        return redirect("/admin/cards")
    ids = [int(value) for value in request.form.getlist("ids") if str(value).isdigit()]
    action = request.form.get("action", "")
    if not ids:
        flash("اختر طالبًا واحدًا على الأقل.", "error")
        return redirect("/admin/cards")
    marks = ",".join("?" for _ in ids)
    if action in STUDENT_TYPES:
        db().execute(f"update users set student_type=? where id in ({marks}) and role='student'",
                     [action, *ids])
        db().commit()
        flash(f"تم تحويل {len(ids)} طالبًا إلى «{STUDENT_TYPES[action]}».", "success")
    elif action == "regenerate":
        for student_id in ids:
            db().execute("update users set card_code=?, card_issued_at=?, card_revoked=0 where id=? and role='student'",
                         (new_card_code(), now_str(), student_id))
        db().commit()
        flash(f"تم إصدار بطاقات جديدة لـ {len(ids)} طالبًا، وتوقفت البطاقات القديمة.", "success")
    elif action == "disable":
        db().execute(f"update users set card_revoked=1 where id in ({marks}) and role='student'", ids)
        db().commit()
        flash(f"تم إيقاف بطاقات {len(ids)} طالبًا. يمكن إعادة تفعيلها أو إصدار بطاقة جديدة.", "success")
    elif action == "enable":
        db().execute(f"update users set card_revoked=0 where id in ({marks}) and role='student'", ids)
        db().commit()
        flash(f"تم تفعيل بطاقات {len(ids)} طالبًا.", "success")
    return redirect("/admin/cards")


@app.route("/admin/cards/print")
@admin_required
def admin_cards_print():
    raw_ids = request.args.get("ids", "")
    ids = [int(value) for value in re.findall(r"\d+", raw_ids)]
    copies = max(1, min(request.args.get("copies", 1, type=int) or 1, 20))
    where, args = "", ()
    if ids:
        where = f"and u.id in ({','.join('?' for _ in ids)})"
        args = tuple(ids)
    else:
        card_type = request.args.get("type", "all")
        if card_type in STUDENT_TYPES:
            where = "and u.student_type=?"
            args = (card_type,)
    students = _card_students("and u.approved=1 " + where, args)
    cards = []
    for student in students:
        if not student["card_code"]:
            continue
        item = dict(student)
        item["barcode_svg"] = code39_svg(student["card_code"])
        item["type_label"] = STUDENT_TYPES.get(student["student_type"], "طالب")
        for _ in range(copies):
            cards.append(item)
    cards = cards[:300]
    if not cards:
        flash("لا يوجد طلاب مطابقون لطباعة البطاقات.", "info")
        return redirect("/admin/cards")
    return render_template("admin/cards_print.html", cards=cards, copies=copies)


@app.route("/admin/students/<int:student_id>/card/regenerate", methods=["POST"])
@admin_required
def admin_student_card_regenerate(student_id):
    if preview_block():
        return redirect("/admin/cards")
    student = get_student(student_id)
    run("update users set card_code=?, card_issued_at=?, card_revoked=0 where id=?",
        (new_card_code(), now_str(), student_id))
    flash(f"تم إصدار بطاقة جديدة لـ {student['name']}، والبطاقة القديمة توقفت.", "success")
    return redirect(request.referrer or "/admin/cards")


@app.route("/admin/students/<int:student_id>/card/toggle", methods=["POST"])
@admin_required
def admin_student_card_toggle(student_id):
    if preview_block():
        return redirect("/admin/cards")
    student = get_student(student_id)
    run("update users set card_revoked=1-card_revoked where id=?", (student_id,))
    updated = row("select card_revoked from users where id=?", (student_id,))
    flash("تم إيقاف بطاقة " + student["name"] + "." if updated and updated["card_revoked"]
          else "تم تفعيل بطاقة " + student["name"] + ".", "success")
    return redirect(request.referrer or "/admin/cards")


# ───────────────────────────── الأدمن: التقارير ─────────────────────────────
@app.route("/admin/reports")
@admin_required
def admin_reports():
    days = int(request.args.get("days") or 30)
    days = days if days in (7, 30, 90) else 30
    stage_filter = request.args.get("stage")
    start = (utcnow() - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    students = rows(
        """select u.*, s.name stage_name,
                  (select coalesce(sum(seconds),0) from watch_days w where w.user_id=u.id and w.day>=?) sec,
                  (select count(*) from watch_logs w where w.user_id=u.id and w.completed=1) completed,
                  (select count(*) from login_logs l where l.user_id=u.id and substr(l.logged_in_at,1,10)>=?) logins,
                  (select max(logged_in_at) from login_logs l where l.user_id=u.id) last_login,
                  (select coalesce(avg(case when a.total>0 then a.score*100.0/a.total end),0)
                     from attempts a where a.user_id=u.id and a.status!='in_progress') avg_score
           from users u join stages s on s.id=u.stage_id where u.role='student'""",
        (start, start),
    )
    if stage_filter:
        students = [s for s in students if str(s["stage_id"]) == stage_filter]
    students.sort(key=lambda s: s["sec"], reverse=True)
    stage_activity = rows(
        """select s.name, coalesce(sum(wd.seconds),0) sec, count(distinct wd.user_id) students
           from stages s left join users u on u.stage_id=s.id and u.role='student'
           left join watch_days wd on wd.user_id=u.id and wd.day>=?
           group by s.id order by s.sort""",
        (start,),
    )
    top_lessons = rows(
        """select l.title, u.title unit_title, coalesce(sum(wd.seconds),0) sec, count(distinct wd.user_id) learners
           from lessons l join units u on u.id=l.unit_id
           left join watch_days wd on wd.lesson_id=l.id and wd.day>=?
           group by l.id order by sec desc limit 8""",
        (start,),
    )
    return render_template(
        "admin/reports.html", students=students, days=days, start=start,
        stage_activity=stage_activity, top_lessons=top_lessons,
        stages=rows("select * from stages order by sort, id"), stage_filter=stage_filter or "",
    )


@app.route("/admin/reports.csv")
@admin_required
def admin_reports_csv():
    days = int(request.args.get("days") or 30)
    start = (utcnow() - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    data = rows(
        """select u.name, u.username, u.phone, u.parent_phone, s.name stage,
                  (select coalesce(sum(seconds),0) from watch_days w where w.user_id=u.id and w.day>=?) sec,
                  (select count(*) from login_logs l where l.user_id=u.id and substr(l.logged_in_at,1,10)>=?) logins,
                  (select count(*) from watch_logs w where w.user_id=u.id and w.completed=1) completed
           from users u join stages s on s.id=u.stage_id where u.role='student' order by u.name""",
        (start, start),
    )
    out = io.StringIO()
    out.write("\ufeff")
    writer = csv.writer(out)
    writer.writerow(["الاسم", "هاتف الطالب / اسم المستخدم", "هاتف ولي الأمر", "المرحلة", "دقائق المشاهدة", "مرات الدخول", "دروس مكتملة"])
    for item in data:
        writer.writerow([item["name"], f_phone(item["phone"]) or item["username"], f_phone(item["parent_phone"]), item["stage"], item["sec"] // 60, item["logins"], item["completed"]])
    response = app.response_class(out.getvalue(), mimetype="text/csv; charset=utf-8")
    response.headers["Content-Disposition"] = f"attachment; filename=islam-biology-report-{days}d.csv"
    return response


# ───────────────────────────── الأدمن: الإعدادات ─────────────────────────────
# ───────────────────────────── الأدمن: روابط الدعوة ─────────────────────────────
def _invite_rows(where="", args=()):
    items = rows(
        f"""select i.*, l.title lesson_title, l.sort lesson_sort, u.title unit_title, u.id unit_id, u.sort unit_sort,
                   s.name stage_name, s.id stage_id, s.sort stage_sort,
                   g.name guest_name,
                   coalesce((select seconds from watch_logs w where w.user_id=i.used_by and w.lesson_id=i.lesson_id),0) watched
            from invites i join lessons l on l.id=i.lesson_id join units u on u.id=l.unit_id
                 join stages s on s.id=l.stage_id left join users g on g.id=i.used_by
            {where} order by i.id desc""",
        args,
    )
    for item in items:
        item["url"] = invite_url(item["code"])
        used = parse_dt(item["used_at"])
        expired = bool(used) and utcnow() - used > timedelta(hours=GUEST_HOURS)
        item["status"] = ("revoked" if item["revoked"] else "expired" if expired
                          else "used" if item["used_at"] else "unused")
    return items


INVITES_PER_SHEET = 20  # عدد الباركودات (QR) في ورقة A4 واحدة


def _invite_sort_key(item):
    return (item["stage_sort"] or 0, item["stage_id"], item["unit_sort"] or 0, item["unit_id"],
            item["lesson_sort"] or 0, item["lesson_id"], item["id"])


def _invite_groups(items):
    """وحدة ← حلقة ← دعوات، بترتيب ثابت (المرحلة، الوحدة، الحلقة، رقم الدعوة)."""
    groups, by_unit, by_lesson = [], {}, {}
    for item in sorted(items, key=_invite_sort_key):
        group = by_unit.get(item["unit_id"])
        if group is None:
            group = by_unit[item["unit_id"]] = {
                "unit_id": item["unit_id"], "unit_title": item["unit_title"],
                "stage_name": item["stage_name"], "lessons": [], "total": 0, "unused": 0}
            groups.append(group)
        lesson = by_lesson.get(item["lesson_id"])
        if lesson is None:
            lesson = by_lesson[item["lesson_id"]] = {"title": item["lesson_title"], "invites": []}
            group["lessons"].append(lesson)
        lesson["invites"].append(item)
        group["total"] += 1
        group["unused"] += item["status"] == "unused"
    return groups


@app.route("/admin/invites")
@admin_required
def admin_invites():
    items = _invite_rows()
    lessons = rows(
        """select l.id, l.title, s.name stage_name, u.title unit_title
           from lessons l join units u on u.id=l.unit_id join stages s on s.id=l.stage_id
           order by s.sort, s.id, u.sort, u.id, l.sort, l.id"""
    )
    units = rows("select u.id, u.title, s.name stage_name, s.id stage_id from units u join stages s on s.id=u.stage_id order by s.sort, u.sort, u.id")
    new_count = request.args.get("new", type=int) or 0
    new_ids = {i["id"] for i in items[:new_count]}  # _invite_rows مرتبة من الأحدث
    counts = {k: sum(1 for i in items if i["status"] == k) for k in ("unused", "used", "expired", "revoked")}
    return render_template("admin/invites.html", items=items, groups=_invite_groups(items), lessons=lessons,
                           units=units, new_count=new_count, new_ids=new_ids, counts=counts,
                           guest_hours=GUEST_HOURS, per_sheet=INVITES_PER_SHEET, qr_ok=segno is not None)


@app.route("/admin/invites", methods=["POST"])
@admin_required
def admin_invites_create():
    if preview_block():
        return redirect("/admin/invites")
    lesson_id = request.form.get("lesson_id", type=int)
    count = max(1, min(request.form.get("count", 1, type=int) or 1, 50))
    note = request.form.get("note", "").strip()[:120] or None
    if not lesson_id or not row("select 1 from lessons where id=?", (lesson_id,)):
        flash("اختر الحلقة أولًا.", "error")
        return redirect("/admin/invites")
    for _ in range(count):
        run("insert into invites(code, lesson_id, note) values(?,?,?)", (new_invite_code(), lesson_id, note))
    flash(f"تم إنشاء {count} رابط دعوة.", "success")
    return redirect(f"/admin/invites?new={count}")


@app.route("/admin/invites/batch", methods=["POST"])
@admin_required
def admin_invites_batch():
    """إنشاء روابط دعوة لجميع دروس وحدة معينة."""
    if preview_block():
        return redirect("/admin/invites")
    unit_id = request.form.get("unit_id", type=int)
    per_lesson = max(1, min(request.form.get("per_lesson", 1, type=int) or 1, 20))
    note = request.form.get("note", "").strip()[:120] or None
    if not unit_id or not row("select 1 from units where id=?", (unit_id,)):
        flash("اختر الوحدة أولًا.", "error")
        return redirect("/admin/invites")
    lessons = rows("select id from lessons where unit_id=? and is_published=1 order by sort, id", (unit_id,))
    if not lessons:
        flash("لا توجد دروس منشورة في هذه الوحدة.", "error")
        return redirect("/admin/invites")
    total = 0
    for lesson in lessons:
        for _ in range(per_lesson):
            run("insert into invites(code, lesson_id, note) values(?,?,?)", (new_invite_code(), lesson["id"], note))
            total += 1
    flash(f"تم إنشاء {total} رابط دعوة لـ {len(lessons)} درسًا ({per_lesson} لكل درس).", "success")
    return redirect(f"/admin/invites?new={total}")


@app.route("/admin/invites/<int:invite_id>/qr.svg")
@admin_required
def admin_invite_qr(invite_id):
    found = row("select code from invites where id=?", (invite_id,))
    if not found:
        abort(404)
    if segno is None:
        return Response("QR library missing: run  pip install segno", status=501, mimetype="text/plain")
    buf = io.BytesIO()
    segno.make(invite_url(found["code"]), error="m").save(
        buf, kind="svg", scale=10, border=2, dark="#06281c", light="#ffffff", xmldecl=False, nl=False)
    return Response(buf.getvalue(), mimetype="image/svg+xml", headers={"Cache-Control": "private, max-age=3600"})


@app.route("/admin/invites/print")
@admin_required
def admin_invites_print():
    status = request.args.get("status", "unused")
    items = [i for i in _invite_rows() if status == "all" or i["status"] == status]
    return render_template("admin/invites_print.html", items=items)


@app.route("/admin/invites/pdf")
@admin_required
def admin_invites_pdf():
    """ورقة طباعة A4: 20 باركود (QR) في كل صفحة (4 × 5).

    ?ids=1,2,3        دعوات محددة بالأرقام
    ?status=unused    unused | used | expired | revoked | all
    ?unit_id=5        وحدة واحدة
    ?limit=20         أول N دعوة بعد الترتيب
    """
    ids_raw = request.args.get("ids", "")
    status = request.args.get("status", "unused")
    unit_id = request.args.get("unit_id", type=int)
    limit = request.args.get("limit", type=int)
    items = _invite_rows()
    if ids_raw:
        wanted = {int(x) for x in re.findall(r"\d+", ids_raw)[:500]}
        items = [i for i in items if i["id"] in wanted]
        status = "selected"
    else:
        if status != "all":
            items = [i for i in items if i["status"] == status]
        if unit_id:
            items = [i for i in items if i["unit_id"] == unit_id]
    items.sort(key=_invite_sort_key)
    if limit and limit > 0:
        items = items[:min(limit, 500)]
    pages = [items[k:k + INVITES_PER_SHEET] for k in range(0, len(items), INVITES_PER_SHEET)]
    units = rows("select u.id, u.title, s.name stage_name from units u join stages s on s.id=u.stage_id order by s.sort, u.sort, u.id")
    return render_template("admin/invites_pdf.html", items=items, pages=pages, status=status, unit_id=unit_id,
                           limit=limit, units=units, per_sheet=INVITES_PER_SHEET, guest_hours=GUEST_HOURS,
                           qr_ok=segno is not None)


@app.route("/admin/invites/<int:invite_id>/revoke", methods=["POST"])
@admin_required
def admin_invite_revoke(invite_id):
    if preview_block():
        return redirect("/admin/invites")
    run("update invites set revoked=1-coalesce(revoked,0) where id=?", (invite_id,))
    return redirect("/admin/invites")


@app.route("/admin/invites/<int:invite_id>/delete", methods=["POST"])
@admin_required
def admin_invite_delete(invite_id):
    if preview_block():
        return redirect("/admin/invites")
    found = row("select used_by from invites where id=?", (invite_id,))
    if found and found["used_by"]:
        run("delete from users where id=? and role='guest'", (found["used_by"],))
    run("delete from invites where id=?", (invite_id,))
    flash("حُذف رابط الدعوة.", "success")
    return redirect("/admin/invites")


@app.route("/admin/settings")
@admin_required
def admin_settings():
    info = {
        "db_size": round(os.path.getsize(DB_PATH) / 1024, 1) if os.path.exists(DB_PATH) else 0,
        "pdf_count": row("select count(*) c from pdfs")["c"],
        "data_dir": DATA,
    }
    return render_template("admin/settings.html", wa_config=wa_config(), info=info,
                           video_cover=get_setting("video_cover", ""))


@app.route("/admin/settings/profile", methods=["POST"])
@admin_required
def admin_settings_profile():
    if preview_block():
        flash("الإعدادات غير متاحة أثناء المعاينة. اخرج من وضع المعاينة أولًا.", "info")
        return redirect("/admin/settings#account")
    name = request.form.get("name", "").strip()
    if name:
        run("update users set name=? where id=?", (name, g.user["id"]))
        flash("تم تحديث اسم الحساب.", "success")
    else:
        flash("اكتب الاسم المعروض أولًا.", "error")
    return redirect("/admin/settings#account")


@app.route("/admin/settings/password", methods=["POST"])
@admin_required
def admin_settings_password():
    if preview_block():
        flash("الإعدادات غير متاحة أثناء المعاينة. اخرج من وضع المعاينة أولًا.", "info")
        return redirect("/admin/settings#security")
    current = request.form.get("current_password", "")
    new_password = request.form.get("new_password", "")
    if not check_password_hash(g.user["password_hash"], current):
        flash("كلمة السر الحالية غير صحيحة.", "error")
    elif len(new_password) < 6:
        flash("كلمة السر الجديدة يجب أن تكون 6 أحرف على الأقل.", "error")
    else:
        run("update users set password_hash=? where id=?", (generate_password_hash(new_password), g.user["id"]))
        flash("تم تغيير كلمة سر الأدمن.", "success")
    return redirect("/admin/settings#security")


@app.route("/admin/settings/whatsapp", methods=["POST"])
@admin_required
def admin_settings_whatsapp():
    if preview_block():
        flash("الإعدادات غير متاحة أثناء المعاينة. اخرج من وضع المعاينة أولًا.", "info")
        return redirect("/admin/settings")
    site_url = request.form.get("site_url", "").strip()
    if site_url and not site_url.lower().startswith(("http://", "https://")):
        site_url = "https://" + site_url
    site_url = site_url.rstrip("/")
    run("insert into settings(key, value) values(?,?) on conflict(key) do update set value=excluded.value",
        ("site_url", site_url))
    flash("تم حفظ رابط الموقع (يظهر في رسائل واتساب وبطاقات الطلاب).", "success")
    return redirect("/admin/settings#" + (request.form.get("tab") or "account"))




# ───────────────────────────── صورة غلاف الفيديوهات (واحدة لكل الدروس) ─────────────────────────────
COVER_MAX_BYTES = 5 * 1024 * 1024


def _image_ext(head):
    """يتعرّف على نوع الصورة من محتواها الفعلي لا من اسمها."""
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return ""


def _remove_cover_file():
    old = get_setting("video_cover", "")
    if old and os.path.basename(old) == old:
        try:
            os.remove(os.path.join(MEDIA_DIR, old))
        except OSError:
            pass


@app.route("/media/video-cover")
def media_video_cover():
    name = get_setting("video_cover", "")
    if not g.user or not name or os.path.basename(name) != name:
        abort(404)
    resp = send_from_directory(MEDIA_DIR, name, max_age=31536000)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


@app.route("/admin/settings/video-cover", methods=["POST"])
@admin_required
def admin_settings_video_cover():
    if preview_block():
        flash("الإعدادات غير متاحة أثناء المعاينة. اخرج من وضع المعاينة أولًا.", "info")
        return redirect("/admin/settings#account")
    uploaded = request.files.get("cover")
    if not uploaded or not uploaded.filename:
        flash("اختر صورة أولًا.", "error")
        return redirect("/admin/settings#account")
    data = uploaded.read(COVER_MAX_BYTES + 1)
    if len(data) > COVER_MAX_BYTES:
        flash("الصورة أكبر من 5 ميجابايت. صغّرها وحاول مرة أخرى.", "error")
        return redirect("/admin/settings#account")
    ext = _image_ext(data[:16])
    if not ext:
        flash("الصيغة غير مدعومة. استخدم صورة JPG أو PNG أو WEBP.", "error")
        return redirect("/admin/settings#account")
    name = f"video-cover-{uuid.uuid4().hex[:12]}.{ext}"
    with open(os.path.join(MEDIA_DIR, name), "wb") as fh:
        fh.write(data)
    _remove_cover_file()
    run("insert into settings(key, value) values(?,?) on conflict(key) do update set value=excluded.value",
        ("video_cover", name))
    flash("تم حفظ صورة الفيديو، وتظهر الآن في كل الدروس.", "success")
    return redirect("/admin/settings#account")


@app.route("/admin/settings/video-cover/delete", methods=["POST"])
@admin_required
def admin_settings_video_cover_delete():
    if preview_block():
        flash("الإعدادات غير متاحة أثناء المعاينة. اخرج من وضع المعاينة أولًا.", "info")
        return redirect("/admin/settings#account")
    _remove_cover_file()
    run("delete from settings where key='video_cover'")
    flash("تم حذف صورة الفيديو، وعاد الغلاف الافتراضي.", "success")
    return redirect("/admin/settings#account")


@app.route("/admin/backup")
@admin_required
def admin_backup():
    path = os.path.join(DATA, "app.db")
    return send_file(path, as_attachment=True,
                     download_name=f"islam-biology-backup-{utcnow().strftime('%Y%m%d-%H%M')}.db")


# ───────────────────────────── الأخطاء ─────────────────────────────
@app.errorhandler(403)
def error_403(_e):
    return render_template("error.html", code=403, title="ليست لديك صلاحية",
                           message="هذه الصفحة مخصصة لحساب آخر. ارجع إلى مساحتك أو سجّل الدخول بحساب مناسب."), 403


@app.errorhandler(404)
def error_404(_e):
    return render_template("error.html", code=404, title="الصفحة غير موجودة",
                           message="ربما تم نقل الدرس أو حذفه. جرّب العودة إلى المكتبة."), 404


@app.errorhandler(413)
def error_413(_e):
    return render_template("error.html", code=413, title="الملف كبير جدًا",
                           message="الحد الأقصى للملف 64 ميجابايت. اختر ملفًا أصغر وحاول مجددًا."), 413


# ───────────────────────────── بيانات البداية (تُكتب عند أول تشغيل فقط) ─────────────────────────────
# تُنشأ المراحل والوحدات وملفات PDF والاختبارات وحساب المعلم فقط.
# لا حسابات طلاب ولا نشاط وهمي: كل ما يُضاف بعد ذلك حقيقي.


# تقبل صفحات الدروس أي رابط YouTube أو Vimeo أو Dailymotion أو Google Drive أو Bunny أو ملف mp4/webm مباشر.
STAGES = [
    {
        "name": "الصف الأول الثانوي",
        "subtitle": "أساسيات علم الأحياء · الترم الأول",
        "accent": "emerald",
        "sort": 1,
        "units": [
            {
                "title": "الوحدة الأولى · الكيمياء الحيوية",
                "subtitle": "جزيئات الحياة وطريقة عملها",
                "color1": "#34D399",
                "color2": "#065F46",
                "icon": "dna",
                "sort": 1,
                "lessons": [
                    ("مدخل إلى علم الأحياء", "رحلة من الذرة إلى الكائن الحي، وكيف ندرس الحياة بأدوات العلم.", 7 * 60 + 40),
                    ("الكربوهيدرات", "السكريات الأحادية والثنائية والعديدة، ومصادرها ووظائفها في الخلية.", 9 * 60 + 15),
                    ("الليبيدات", "الدهون والزيوت والفوسفوليبيدات والستيرويدات، ودورها في الطاقة والأغشية.", 8 * 60 + 20),
                    ("البروتينات", "الأحماض الأمينية والروابط البيبتيدية ومستويات التركيب البروتيني.", 10 * 60 + 5),
                    ("الإنزيمات", "كيف تُسرّع الإنزيمات التفاعلات، وما الذي يوقف نشاطها؟", 8 * 60 + 50),
                ],
            },
            {
                "title": "الوحدة الثانية · الخلية",
                "subtitle": "وحدة البناء الأساسية للحياة",
                "color1": "#2DD4BF",
                "color2": "#115E59",
                "icon": "microscope",
                "sort": 2,
                "lessons": [
                    ("الخلية وتركيبها", "العضيات المختلفة ووظيفة كل عضية داخل الخلية حقيقية النواة.", 11 * 60 + 10),
                    ("الغشاء البلازمي والنقل", "الانتشار والخاصية الأسموزية والنقل النشط عبر الغشاء.", 9 * 60 + 45),
                    ("الانقسام الميتوزي", "مراحل الانقسام غير المباشر وأهميته في نمو الخلايا وتعويضها.", 10 * 60 + 30),
                    ("الانقسام الميوزي", "الانقسام الاختزالي وتكوين الأمشاج وتنوع الصفات الوراثية.", 12 * 60),
                ],
            },
        ],
    },
    {
        "name": "الصف الثاني الثانوي",
        "subtitle": "الوراثة والتكاثر · الترم الأول",
        "accent": "ocean",
        "sort": 2,
        "units": [
            {
                "title": "الوحدة الأولى · الوراثة",
                "subtitle": "كيف تنتقل صفات الحياة عبر الأجيال",
                "color1": "#38BDF8",
                "color2": "#075985",
                "icon": "dna-2",
                "sort": 1,
                "lessons": [
                    ("قوانين مندل", "الانعزال والتوزيع الحر، وحل مسائل التهجين خطوة بخطوة.", 12 * 60 + 20),
                    ("الكروموسومات", "التركيب الكروموسومي، والكروماتين، والاختلالات العددية.", 9 * 60 + 5),
                    ("الحمض النووي DNA", "التركيب اللولبي المزدوج وقواعد النيتروجين وطريقة التضاعف.", 11 * 60 + 40),
                    ("الشفرة الوراثية", "من DNA إلى RNA إلى البروتين: الترجمة داخل الريبوسوم.", 10 * 60 + 15),
                ],
            },
            {
                "title": "الوحدة الثانية · التكاثر",
                "subtitle": "استمرار الحياة وتنوعها",
                "color1": "#F0ABFC",
                "color2": "#6B21A8",
                "icon": "seedling",
                "sort": 2,
                "lessons": [
                    ("التكاثر اللاجنسي", "التبرعم والتجزئة والتكاثر الخضري في النباتات.", 8 * 60 + 35),
                    ("التكاثر الجنسي في النبات", "الزهرة والتلقيح والإخصاب وتكوين الثمرة والبذرة.", 10 * 60 + 50),
                    ("التكاثر في الإنسان", "الجهاز التناسلي ودورة الحيض وتكوين الأمشاج.", 11 * 60 + 25),
                ],
            },
        ],
    },
    {
        "name": "الصف الثالث الثانوي",
        "subtitle": "المناعة والتنظيم · الترم الأول",
        "accent": "violet",
        "sort": 3,
        "units": [
            {
                "title": "الوحدة الأولى · المناعة",
                "subtitle": "جيش الجسم في مواجهة الميكروبات",
                "color1": "#FBBF24",
                "color2": "#92400E",
                "icon": "shield-check",
                "sort": 1,
                "lessons": [
                    ("خطوط الدفاع الأولى", "الجلد والأغشية المخاطية والإفرازات الدفاعية.", 7 * 60 + 50),
                    ("المناعة الطبيعية", "الخلايا البلعمية والالتهاب والإنترفيرون.", 9 * 60 + 30),
                    ("المناعة المكتسبة", "الخلايا التائية والبائية والذاكرة المناعية.", 12 * 60 + 45),
                    ("الأجسام المضادة", "تركيب immunoglobulin وأنواعها وطريقة عملها.", 9 * 60 + 55),
                ],
            },
            {
                "title": "الوحدة الثانية · التنظيم العصبي",
                "subtitle": "كيف يفكّر الجسم ويتصرف",
                "color1": "#A78BFA",
                "color2": "#4C1D95",
                "icon": "brain",
                "sort": 2,
                "lessons": [
                    ("الخلية العصبية", "النيورون والزوائد الشجيرية والمحور وغمد الميالين.", 8 * 60 + 40),
                    ("السيال العصبي", "جهد الراحة وجهد الفعل وانتشار السيال.", 11 * 60 + 15),
                    ("المشابك العصبية", "الناقلات العصبية وكيف تنتقل الإشارة بين الخلايا.", 10 * 60 + 5),
                    ("الدماغ والحبل الشوكي", "أجزاء الجهاز العصبي المركزي ووظائف كل جزء.", 12 * 60 + 30),
                ],
            },
            {
                "title": "الوحدة الثالثة · الهرمونات",
                "subtitle": "التنظيم الكيميائي للجسم",
                "color1": "#FB7185",
                "color2": "#881337",
                "icon": "activity",
                "sort": 3,
                "lessons": [
                    ("الغدد الصماء", "الغدة النخامية والدرقية والكظرية وهرمونات كل منها.", 9 * 60 + 20),
                    ("هرمونات النمو", "هرمون النمو وأثره على العظام والأنسجة.", 8 * 60 + 15),
                    ("تنظيم سكر الدم", "الأنسولين والجلوكاجون ومرض السكري.", 10 * 60 + 40),
                ],
            },
        ],
    },
]

PDFS = [
    ("مذكرة الكيمياء الحيوية", "ملخص شامل للوحدة الأولى مع خرائط ذهنية وأسئلة مراجعة.", "notes/chem-bio.pdf", 1, 1),
    ("أوراق عمل الخلية", "تدريبات مصوّرة على تركيب الخلية والنقل عبر الغشاء.", "notes/cell-worksheets.pdf", 0, 2),
    ("بنك أسئلة الوراثة", "أسئلة اختيار من متعدد ومقالية على قوانين مندل وDNA.", "notes/genetics-bank.pdf", 1, 2),
    ("مراجعة التكاثر", "مقارنات سريعة بين أنواع التكاثر مع رسومات توضيحية.", "notes/reproduction.pdf", 1, 2),
    ("خريطة المناعة الذهنية", "ملخص بصري لخطوط الدفاع والمناعة المكتسبة.", "notes/immunity-map.pdf", 0, 3),
    ("أسئلة المناعة والهرمونات", "اختبارات سابقة مجمعة مع الإجابات النموذجية.", "notes/immunity-exams.pdf", 1, 3),
]

MCQ = "mcq"
TF = "truefalse"
SHORT = "short"
ESSAY = "essay"

EXAMS = [
    {
        "stage": 1,
        "unit": 1,
        "title": "اختبار الكيمياء الحيوية",
        "description": "اختبار شامل على الكربوهيدرات والليبيدات والبروتينات والإنزيمات.",
        "duration": 12,
        "attempts": 3,
        "pass_score": 60,
        "questions": [
            (MCQ, "أي من الآتي يُعد سكرًا أحاديًا؟", ["الجلوكوز", "السكروز", "النشا", "السليلوز"], ["0"], 2, "الجلوكوز سكر أحادي، أما السكروز فثنائي والنشا والسليلوز عديدا التسكر."),
            (MCQ, "اختر جميع المركبات التي تنتمي إلى الليبيدات:", ["الدهون الثلاثية", "الفوسفوليبيدات", "الأحماض الأمينية", "الستيرويدات"], ["0", "1", "3"], 3, "الأحماض الأمينية وحدات بناء البروتينات وليست ليبيدات."),
            (TF, "الإنزيمات تُستهلك أثناء التفاعل وتتحول إلى نواتج.", [], ["false"], 1, "الإنزيمات محفزات حيوية لا تُستهلك، وتخرج من التفاعل كما هي."),
            (SHORT, "ما اسم الرابطة التي تربط بين الأحماض الأمينية في البروتين؟", [], ["البيبتيدية", "رابطة بيبتيدية", "peptide"], 2, "الرابطة البيبتيدية تنشأ بين مجموعة الأمين ومجموعة الكربوكسيل."),
            (ESSAY, "اشرح بأسلوبك تأثير ارتفاع درجة الحرارة على نشاط الإنزيم.", [], [], 2, "الحرارة المرتفعة تغيّر شكل الإنزيم (تفسخ) فيفقد موقعه الفعال ويتوقف عمله."),
        ],
    },
    {
        "stage": 1,
        "unit": 2,
        "title": "اختبار الخلية",
        "description": "عشر دقائق تقيس فهمك لتركيب الخلية والانقسام الخلوي.",
        "duration": 10,
        "attempts": 2,
        "pass_score": 60,
        "questions": [
            (MCQ, "ما العضية المسؤولة عن إنتاج الطاقة ATP في الخلية؟", ["الميتوكوندريا", "الريبوسوم", "الليسوسوم", "جهاز جولجي"], ["0"], 2, "الميتوكوندريا هي مصنع الطاقة في الخلية."),
            (TF, "الانقسام الميوزي ينتج خلايا ثنائية المجموعة الكروموسومية.", [], ["false"], 1, "الميوزي ينتج أربع خلايا أحادية المجموعة الكروموسومية."),
            (SHORT, "ما اسم عملية انتقال الماء عبر الغشاء من تركيز عالٍ إلى تركيز منخفض؟", [], ["الأسموزية", "الخاصية الأسموزية", "osmosis"], 2, "الانتشار البسيط للماء عبر غشاء شبه منفذ هو الأسموزية."),
            (ESSAY, "قارن بين الانقسام الميتوزي والميوزي من حيث الناتج والهدف.", [], [], 3, "الميتوزي: خليتان متطابقتان ثنائيتان، هدفه النمو والتعويض. الميوزي: أربع خلايا أحادية، هدفه تكوين الأمشاج."),
        ],
    },
    {
        "stage": 2,
        "unit": 3,
        "title": "اختبار الوراثة",
        "description": "قوانين مندل والحمض النووي والشفرة الوراثية.",
        "duration": 15,
        "attempts": 3,
        "pass_score": 60,
        "questions": [
            (MCQ, "الحمض النووي الذي ينقل الشفرة الوراثية من النواة إلى الريبوسوم هو:", ["mRNA", "tRNA", "rRNA", "DNA"], ["0"], 2, "mRNA هو الحمض الرسول الذي يحمل الشفرة إلى السيتوبلازم."),
            (MCQ, "نسبة 3:1 الظاهرية تنتج عن تهجين:", ["فردين غير متماثلين لصفة واحدة", "فردين متماثلين لصفة واحدة", "فردين لصفتين مختلفتين", "فرد أحادي لصفة واحدة"], ["0"], 2, "تهجين فردين هجينين (Aa × Aa) يعطي 3 سائد : 1 متنحٍ."),
            (TF, "الجين السائد يظهر أثره حتى في وجود الجين المتنحي.", [], ["true"], 1, "السائد يظهر في الفرد الهجين Aa."),
            (SHORT, "ما عدد الكروموسومات في الخلية الجنسية البشرية؟", [], ["23", "٢٣"], 2, "الخلية الجنسية أحادية (n=23)."),
            (ESSAY, "اشرح قانون مندل الأول مع مثال توضيحي.", [], [], 3, "قانون الانعزال: ينفصل زوج الجينات أثناء تكوين الأمشاج، فيحمل كل مشيج جينًا واحدًا."),
        ],
    },
    {
        "stage": 3,
        "unit": 5,
        "title": "اختبار المناعة",
        "description": "خطوط الدفاع والمناعة الطبيعية والمكتسبة والأجسام المضادة.",
        "duration": 14,
        "attempts": 3,
        "pass_score": 60,
        "questions": [
            (MCQ, "أي الخلايا تفرز الأجسام المضادة؟", ["الخلايا البلازمية", "الخلايا التائية القاتلة", "الخلايا البلعمية", "الصفائح الدموية"], ["0"], 2, "الخلايا البائية تتمايز إلى بلازمية تفرز الأجسام المضادة."),
            (MCQ, "أي نوع من الأجسام المضادة يوجد في المخاط والإفرازات؟", ["IgA", "IgG", "IgM", "IgE"], ["0"], 2, "IgA موجود في الأغشية المخاطية والإفرازات."),
            (TF, "في المناعة السلبية تنتقل الأجسام المضادة جاهزة إلى الجسم.", [], ["true"], 1, "مثال: الأجسام المضادة من الأم إلى الجنين عبر المشيمة."),
            (SHORT, "ما اسم الخلايا التي تقتل الخلايا المصابة بالفيروسات؟", [], ["التائية القاتلة", "الخلايا التائية القاتلة", "tc"], 2, "الخلايا التائية القاتلة تفرز مواد تقتل الخلية المصابة."),
            (ESSAY, "وضّح الفرق بين المناعة الطبيعية والمناعة المكتسبة.", [], [], 3, "الطبيعية فطرية وسريعة وغير متخصصة، والمكتسبة متخصصة وتكوّن ذاكرة مناعية."),
        ],
    },
]


def _hash(pw):
    return generate_password_hash(pw)


def _add_exam(conn, stage_id, unit_id, spec):
    eid = conn.execute(
        "insert into exams(stage_id, unit_id, title, description, duration_min, max_attempts, pass_score, is_published) values(?,?,?,?,?,?,?,1)",
        (stage_id, unit_id, spec["title"], spec["description"], spec["duration"], spec["attempts"], spec["pass_score"]),
    ).lastrowid
    qids = []
    for i, (kind, text, options, correct, points, explanation) in enumerate(spec["questions"], 1):
        qid = conn.execute(
            "insert into questions(exam_id, kind, text, options, correct, points, sort, explanation) values(?,?,?,?,?,?,?,?)",
            (eid, kind, text, json.dumps(options, ensure_ascii=False), json.dumps(correct, ensure_ascii=False), points, i, explanation),
        ).lastrowid
        qids.append(qid)
    return eid, qids


def seed_data(conn):
    """بيانات البداية: هيكل المنهج + حساب المعلم فقط (تُنفَّذ مرة واحدة على قاعدة فارغة)."""
    if conn.execute("select count(*) from users").fetchone()[0]:
        return

    # ── المراحل والوحدات (الدروس يضيفها المعلم من لوحة التحكم) ──
    for st in STAGES:
        sid = conn.execute(
            "insert into stages(name, subtitle, accent, sort) values(?,?,?,?)",
            (st["name"], st["subtitle"], st["accent"], st["sort"]),
        ).lastrowid
        for un in st["units"]:
            conn.execute(
                "insert into units(stage_id, title, subtitle, color1, color2, icon, sort) values(?,?,?,?,?,?,?)",
                (sid, un["title"], un["subtitle"], un["color1"], un["color2"], un["icon"], un["sort"]),
            )

    # ── ملفات PDF ─────────────────────────────────────────────
    for title, desc, path, allow_dl, stage_id in PDFS:
        full = os.path.join(PDF_DIR, path)
        if not os.path.exists(full):
            # ملفات البداية المحلية اختيارية؛ عند النشر على درايف لا تُضاف روابط مكسورة.
            continue
        size_kb = max(1, round(os.path.getsize(full) / 1024))
        conn.execute(
            "insert into pdfs(stage_id, title, description, file_path, allow_download, size_kb) values(?,?,?,?,?,?)",
            (stage_id, title, desc, path, allow_dl, size_kb),
        )

    # ── الاختبارات ────────────────────────────────────────────
    for spec in EXAMS:
        _add_exam(conn, spec["stage"], spec["unit"], spec)

    # ── حساب المعلم ───────────────────────────────────────────
    admin_pw = os.environ.get("ADMIN_PASSWORD") or secrets.token_urlsafe(9)
    conn.execute(
        "insert into users(name, username, password_hash, role, stage_id) values(?,?,?,?,?)",
        ("الأستاذ إسلام", "admin", _hash(admin_pw), "admin", None),
    )
    if not os.environ.get("ADMIN_PASSWORD"):
        with open(os.path.join(DATA, "ADMIN_FIRST_PASSWORD.txt"), "w", encoding="utf-8") as fh:
            fh.write(f"username: admin\npassword: {admin_pw}\n")
        try:
            print(f"\n  Teacher account -> username: admin   password: {admin_pw}\n"
                  "  (saved in data/ADMIN_FIRST_PASSWORD.txt - change it from Settings, then delete the file)\n")
        except (UnicodeEncodeError, OSError):
            pass

    conn.execute("insert into settings(key, value) values('hero_line', ?)", ("كل درس… خطوة أقرب لفهم الحياة.",))
    conn.execute("insert into settings(key, value) values('tagline', ?)", ("منهج الأحياء بلمسة مختلفة",))
    conn.commit()


# ───────────────────────────── التشغيل ─────────────────────────────
init_db()

if __name__ == "__main__":
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "5000")),
            debug=os.environ.get("FLASK_DEBUG") == "1")
