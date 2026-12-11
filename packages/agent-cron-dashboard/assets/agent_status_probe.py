#!/usr/bin/env python3
"""agent_status_probe.py -- one-shot, read-only coding-agent status probe (P9).

The host feeds this file to a remote machine over ssh stdin:

    ssh <host> python3 - --engine=all

and reads one JSON object from stdout. Nothing else is written: the probe never
creates, appends or touches a user file. The single carve-out the design names
(详设 S13 clause, momus P1-4) is SQLite itself: opening a live WAL database with
`mode=ro` makes the reader update the `-shm` read-mark, which is a concurrency
side effect of a read-only open, not a data write. No `-shm`/`-wal` file is
created by this code for a database that does not already carry them.

Hard rules (plan S2, 详设 S13):
  * stdlib only (sqlite3, glob, json, os, sys, time, subprocess);
  * read-only: sqlite `mode=ro`, glob/stat/open-read, /proc read, `ps` pid+comm;
  * env, credentials, `~/.local/share/opencode/auth.json` and
    `~/.zcode/cli/rollout/model-io-sess_*.jsonl` are never opened or echoed;
  * process scan emits `{pid, exe}` only -- cmdline is never read;
  * one JSON object, session cap 40/engine, title cap 120 chars, 256KiB body cap.

`--selftest` runs the red-line assertions against a throwaway temp tree and
prints `SELFTEST OK n=<count>`; it never touches the real home.
"""
import glob
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

MAX_SESSIONS = 40
TITLE_MAX = 120
OUTPUT_CAP = 256 * 1024
ACTIVE_WINDOW_MS = 5 * 60 * 1000
# Sessions touched inside this window are all reported as leads (14h).
COLLAB_LEAD_WINDOW_MS = 14 * 60 * 60 * 1000
# A session counts as *active now* only when its file was written this recently:
# the lifecycle word alone lied (a three-day-old session still said running).
COLLAB_ACTIVE_WINDOW_MS = 45 * 60 * 1000
HEARTBEAT_MS = 15 * 60 * 1000
PROCESS_CAP = 2000

# Collab graph (lead session -> worker task edges; 详设 协同连线图 2026-12-08).
OMO_PROJECTS = os.path.join(".omo", "agent", "projects")
OMO_SHARDS = os.path.join(".omo", "agent", "rpc", "shards")
# Raised so a normal fleet round never truncates the graph (the board hides
# idle leads by default instead of cutting rows).
COLLAB_LEAD_CAP = 400
COLLAB_WORKERS_PER_LEAD = 64
COLLAB_WORKER_CAP = 400
COLLAB_ORPHAN_WINDOW_MS = 7 * 24 * 3600 * 1000
COLLAB_HEAD_BYTES = 64 * 1024  # one long first prompt must still fit (8KB cut it mid-line)
COLLAB_TAIL_BYTES = 64 * 1024

# Engine -> exe basename match table (详设 S6.4; G2 three-machine readings pinned).
ENGINE_EXE = {
    "opencode": ("opencode",),
    "zcode": ("zcode", "zcode-cli", "zcode.real"),
    "omo": ("omo",),
}

# The four SQLite databases the probe may open (read-only URI only).
OPENCODE_DB = os.path.join(".local", "share", "opencode", "opencode.db")
ZCODE_DB = os.path.join(".zcode", "cli", "db", "db.sqlite")
OMO_SESSIONS = os.path.join(".omo", "agent", "sessions")


def now_ms():
    return int(time.time() * 1000)


def iso_of_ms(ms):
    """Millisecond epoch (the shape every engine stores) -> ISO 8601 UTC."""
    if ms is None:
        return None
    try:
        return datetime.fromtimestamp(int(ms) / 1000.0, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except (ValueError, OSError, OverflowError):
        return None


def iso_of_text(text):
    """Normalise an ISO text timestamp; unknown shapes stay None (no guessing)."""
    if not isinstance(text, str) or len(text) < 10:
        return None
    return text


def clip(text, limit=TITLE_MAX):
    if not isinstance(text, str):
        return None
    text = text.strip()
    if text == "":
        return None
    return text[:limit]


def local_midnight_ms(at_ms):
    stamp = time.localtime(at_ms / 1000.0)
    start = time.mktime((stamp.tm_year, stamp.tm_mon, stamp.tm_mday, 0, 0, 0, 0, 0, -1))
    return int(start * 1000)


def scan_processes():
    """`{pid, exe}` for every process; comm only, never cmdline."""
    out = []
    if os.path.isdir("/proc"):
        for name in os.listdir("/proc"):
            if not name.isdigit():
                continue
            comm = os.path.join("/proc", name, "comm")
            try:
                with open(comm, "r", encoding="utf-8", errors="replace") as handle:
                    exe = handle.read().strip()
            except OSError:
                continue
            if exe:
                out.append({"pid": int(name), "exe": exe[:64]})
            if len(out) >= PROCESS_CAP:
                break
        return out
    try:
        raw = subprocess.run(["ps", "-axo", "pid,comm"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return out
    for line in raw.splitlines()[1:]:
        parts = line.strip().split(None, 1)
        if len(parts) != 2 or not parts[0].isdigit():
            continue
        out.append({"pid": int(parts[0]), "exe": os.path.basename(parts[1])[:64]})
        if len(out) >= PROCESS_CAP:
            break
    return out


def pid_alive(pid):
    if pid is None:
        return False
    if os.path.isdir("/proc"):
        return os.path.isdir(os.path.join("/proc", str(int(pid))))
    try:
        return subprocess.run(["ps", "-p", str(int(pid)), "-o", "pid="], capture_output=True, text=True, timeout=5).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def engine_process_present(scan, engine):
    names = ENGINE_EXE.get(engine, ())
    for entry in scan:
        exe = entry["exe"]
        for name in names:
            if exe == name or exe.startswith(name + ".") or exe.startswith(name + "-"):
                return True
    return False


def open_ro(path):
    """Open one SQLite file strictly read-only; returns None when absent."""
    if not os.path.isfile(path):
        return None
    try:
        connection = sqlite3.connect("file:%s?mode=ro" % path.replace("?", "%3f"), uri=True, timeout=5)
        connection.execute("PRAGMA query_only=1")
        return connection
    except sqlite3.Error:
        return None


def safe_query(connection, sql, params=(), limit=80):
    try:
        cursor = connection.execute(sql, params)
        return cursor.fetchmany(limit)
    except sqlite3.Error:
        return []


def json_column(text):
    if not isinstance(text, str) or text == "":
        return None
    try:
        return json.loads(text)
    except (ValueError, TypeError):
        return None


def read_head_and_tail(path, head_bytes=COLLAB_HEAD_BYTES, tail_bytes=COLLAB_TAIL_BYTES):
    """First head_bytes then tail_bytes of a file as decoded text (bounded memory)."""
    size = os.path.getsize(path)
    with open(path, "rb") as handle:
        head = handle.read(head_bytes)
        if size > head_bytes + tail_bytes:
            handle.seek(size - tail_bytes)
            handle.readline()  # drop the partial line the seek landed in
            tail = handle.read()
        else:
            # Small file: the whole file is both windows. Reusing the truncated
            # head here would hide the closing lifecycle record (a finished
            # session would keep reporting "running").
            head = handle.seek(0) or handle.read()  # noqa: E701 - whole file, both windows
            tail = head
    return head.decode("utf-8", errors="replace"), tail.decode("utf-8", errors="replace")


def first_json_object(text):
    """Parse the first JSON object found line-by-line; None when absent."""
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            return json.loads(line)
        except ValueError:
            continue
    return None


def lifecycle_of(records):
    """Latest session-lifecycle record; matches both the direct-name shape
    ("type":"session-lifecycle") and the real emitted shape
    ("type":"custom","customType":"session-lifecycle")."""
    found = None
    for record in records:
        if not isinstance(record, dict):
            continue
        if record.get("type") == "session-lifecycle" or record.get("customType") == "session-lifecycle":
            found = record
    return found


def first_user_prompt(records):
    """(origin, firstPrompt) of a lead session: inputSource of the first human
    message plus a clipped copy of it, so the board can say who opened the
    session (interactive human / task / hook) instead of just showing a title."""
    for record in records:
        if not isinstance(record, dict):
            continue
        body = record.get("message") if isinstance(record.get("message"), dict) else None
        if body is None or body.get("role") != "user":
            continue
        origin = record.get("inputSource") if isinstance(record.get("inputSource"), str) else None
        text = ""
        content = body.get("content")
        if isinstance(content, str):
            text = content
        elif isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    parts.append(part["text"])
            text = " ".join(parts)
        text = " ".join(text.split())
        return origin, clip(text, 160) if text != "" else None
    return None, None


def text_of_record(record):
    """The plain text a record carries, message body or tool result."""
    if not isinstance(record, dict):
        return ""
    body = record.get("message") if isinstance(record.get("message"), dict) else record
    content = body.get("content")
    text = ""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
            elif isinstance(part, dict) and isinstance(part.get("content"), str):
                parts.append(part["content"])
        text = " ".join(parts)
    return " ".join(text.split())


def last_say_of(records, role):
    """Newest non-empty text written by `role` in this window."""
    for record in reversed(records):
        if not isinstance(record, dict):
            continue
        body = record.get("message") if isinstance(record.get("message"), dict) else record
        if body.get("role") != role:
            continue
        text = text_of_record(record)
        if text != "":
            return text
    return None


def recent_says_of(records, role, take):
    """Newest up to `take` non-empty texts written by `role`, oldest first."""
    said = []
    for record in reversed(records):
        if not isinstance(record, dict):
            continue
        body = record.get("message") if isinstance(record.get("message"), dict) else record
        if body.get("role") != role:
            continue
        text = text_of_record(record)
        if text != "":
            said.append(text)
        if len(said) >= take:
            break
    said.reverse()
    return " | ".join(said)


STAGE_EVIDENCE_RULES = (
    ("plan", ("plan", "方案", "设计", "提示词")),
    ("dual", ("双精度", "dual", "复审")),
    ("review", ("外审", "review", "判词", "findings", "notes")),
    ("impl", ("实施", "改动", "patch", "diff", "commit", "改动单")),
    ("report", ("质量报告", "批报告", "测试报告", "验证", "qa")),
    ("pr", ("pr", "合入", "merge", "pull")),
)
STAGE_EVIDENCE_HOURS = 72
STAGE_EVIDENCE_DIRS = ("project/report", "reports", "report", "project/docs", "docs")
STAGE_EVIDENCE_DEPTH = 2


def lead_stage_evidence(cwd, at_ms, since_ms=None):
    """What this session's own workspace has dropped, per step of the six.

    Not a guess: every step listed here has a file behind it, with its newest
    modification time. Returns "plan:3:1759...|review:1:..." or None.
    since_ms: 会话开工时刻；比它早 30 分钟以上的文件属于上一轮，不计入本次走位。
    """
    if not isinstance(cwd, str) or cwd == "" or not os.path.isdir(cwd):
        return None
    floor = (float(since_ms) - 30 * 60 * 1000) if isinstance(since_ms, (int, float)) and since_ms > 0 else None
    seen = {}
    for sub in STAGE_EVIDENCE_DIRS:
        base = os.path.join(cwd, sub)
        if not os.path.isdir(base):
            continue
        for root, dirs, files in os.walk(base):
            depth = root[len(base):].count(os.sep)
            if depth >= STAGE_EVIDENCE_DEPTH:
                dirs[:] = []
            for name in files:
                path = os.path.join(root, name)
                try:
                    mtime = os.path.getmtime(path)
                except OSError:
                    continue
                if floor is not None and mtime * 1000 < floor:
                    continue
                if (at_ms - mtime * 1000) / 3600000.0 > STAGE_EVIDENCE_HOURS:
                    continue
                low = name.lower()
                for step, keys in STAGE_EVIDENCE_RULES:
                    if any(key in low for key in keys):
                        count, newest = seen.get(step, (0, 0.0))
                        seen[step] = (count + 1, max(newest, mtime))
                        break
    if len(seen) == 0:
        return None
    parts = []
    for step, (count, newest) in seen.items():
        parts.append("%s:%d:%d" % (step, count, int(newest * 1000)))
    return "|".join(parts)


def _rel_time(ms, at_ms):
    stamp = time.localtime(ms / 1000.0)
    return time.strftime("%m-%d %H:%M", stamp)


def _plan_title(path):
    """The plan's own heading: what this batch is about, in words.

    Skips frontmatter fences, tables and pure-ASCII slugs; a line with Chinese
    wins because that is the sentence a person wrote about the job.
    """
    picked = None
    junk = re.compile(r"^(baseline|sha|commit|branch|version|tag|origin/|```|---|> )", re.I)
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for _ in range(200):
                line = handle.readline()
                if line == "":
                    break
                text = line.strip().lstrip("#").strip().strip("*").strip()
                if text == "" or text == "---" or text.startswith("```") or text.startswith("|"):
                    continue
                text = re.sub(r"^(name|title|batch|方案名)\s*[:：]\s*", "", text, flags=re.I)
                if len(text) < 6 or junk.match(text) or "origin/" in text:
                    continue
                if re.match(r"^[0-9a-f]{7,40}\b", text):
                    continue
                cjk = any("\u4e00" <= ch <= "\u9fff" for ch in text)
                if cjk:
                    return text[:60]
                if picked is None and " " in text:
                    picked = text[:60]
    except OSError:
        return None
    return picked


ENGINE_WORDS = (
    ("momus", "momus"), ("oracle", "oracle"), ("doubao", "doubao-cli"),
    ("codebuddy", "codebuddy"), ("haiku", "haiku"), ("droid", "droid"),
    ("gemini", "gemini"), ("gpt", "gpt"), ("claude", "claude"),
)
VERDICT_RE = re.compile(
    r"(?:VERDICT|判词|结论)\s*[:：]\s*\**\s*(GO|NO_GO|NO-GO|REJECT|CONDITIONAL_GO|CONDITIONAL-GO)",
    re.I,
)


WHO_RE = re.compile(
    r"(?:engine|model|who|executor|执行者|执行引擎|执行模型|引擎|撰写)\s*[:=：]\s*([^\s,，;；)）|]{1,24})",
    re.I,
)
# 「引擎 codebuddy hy4flash」这种不带冒号的写法
WHO_PLAIN_RE = re.compile(r"(?:^|[^\w])(?:引擎|执行引擎)\s*[:：]?\s+([A-Za-z][\w.\-]{1,20})", re.I)


def _clean_who(value):
    """执行者名必须像个名字：不以符号开头、不跨行、不像路径片段。"""
    if not value:
        return None
    text = value.strip().strip("：:，,;；()（）\"'")
    text = text.split("\n")[0].strip()
    # 主控自己干活时台账写的是 master / main / 主控；这是人，不是占位词。
    if text.lower() in ("master", "main", "lead", "master-agent", "主控", "主控代理", "omo", "harness"):
        return "主控"
    if len(text) < 2 or text[0] in "-_/.":
        return None
    # 「待派/待定/TBD」是占位词，不是人。当执行者写出来就是撒谎，宁可空着。
    if text in ("待派", "待定", "未派", "TBD", "tbd", "PENDING", "pending", "待派单"):
        return None
    # 模板里的 {EXEC} / (EXEC) 被当成执行者抄进了台账，别原样显示。
    if re.fullmatch(r"[\{（(]?\s*(EXEC|WHO|NAME|OWNER|TODO)\s*[\}）)]?", text, re.I):
        return None
    text = re.sub(r"[（(].*$", "", text).strip() or text
    if len(text) > 16:
        # “主控→ocx doubao（cascade-71 正向）”说的是谁在干：箭头后面那个才是执行者。
        tail = text.split("→")[-1]
        pat = (r"(doubao[\w.\-]*|codebuddy[\w.\-]*|claude[\w.\-]*|momus|oracle|hydrogen|mcode|gemini[\w.\-]*"
               r"|本地独立子代理|豆包|主控)")
        known = re.search(pat, tail, re.I) or re.search(pat, text, re.I)
        if known:
            return known.group(1)[:16]
        # 「主控→看门狗 canon r1 链」里没有引擎名，但箭头后面才是干活的那条链。
        if "→" in text and len(tail.strip()) >= 2:
            return tail.strip()[:14]
    if re.fullmatch(r"[a-z0-9._\-]{4,}", text) and not re.search(
        r"doubao|oracle|momus|codebuddy|gemini|claude|gpt|haiku|droid|kimi|qwen|glm|deepseek|hy4flash", text
    ):
        return None
    return text[:16]


VERDICT_OK = ("GO", "GO(有条件)", "REJECT", "未定谳", "NO_GO")


def _out_name(out):
    """台账 outputs 有时写 PR 号或一句描述，那不是交付件名，宁可不显示。"""
    base = os.path.basename(str(out or "").strip().rstrip("/"))
    if not base or re.fullmatch(r"[0-9]+", base):
        return ""
    return base if "." in base else ""


def _clean_verdict(value):
    """判词只认那几个词。CREATED+MATCH、四判据全过这类是回执正文，不是判词。"""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text == "":
        return None
    for word in ("NO_GO", "GO(有条件)", "REJECT", "未定谳"):
        if text.upper().startswith(word.upper()):
            return word
    if text.upper() == "GO" or text.upper().startswith("GO "):
        return "GO"
    return None


def _who_of_file(path):
    """产物正文里写的执行者；只看头部 4KB，取第一个像名字的。"""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            head = handle.read(4096)
    except OSError:
        return None
    for hit in WHO_RE.findall(head) + WHO_PLAIN_RE.findall(head):
        who = _clean_who(hit)
        if who:
            return who
    return None


def _who_of_name(name):
    """文件名里写了谁干的就用谁；没写就留空（空着比写「主控」诚实）。"""
    low = name.lower()
    for key, who in ENGINE_WORDS:
        if key in low:
            return who
    return None


def _verdict_of(path):
    """产物的末段判词（GO/REJECT…）；非标准判词（如「未定谳」）原样截 16 字。只看尾部 8KB。"""
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as handle:
            if size > 8192:
                handle.seek(size - 8192)
            chunk = handle.read().decode("utf-8", "replace")
    except OSError:
        return None
    hits = VERDICT_RE.findall(chunk)
    if hits:
        word = hits[-1].upper().replace("-", "_")
        return {"NO_GO": "NO_GO", "CONDITIONAL_GO": "CONDITIONAL_GO"}.get(word, word)
    # 行首常有 🟢/✅/🔴 这类标记，`^\s*` 会把它挡在门外，结论就整行读不到。
    loose = re.findall(r"(?im)^[^\w\n]{0,4}\s*(?:verdict|判词|结论)\s*[:：=]\s*\**\s*([^\n]{1,60})", chunk)
    if not loose:
        return None
    raw = loose[-1].strip().strip("*").strip()
    for word in ("NO_GO", "REJECT", "CONDITIONAL_GO", "GO"):
        if raw.upper().startswith(word):
            return word
    if "未定谳" in raw:
        return "未定谳"
    if "有条件" in raw:
        return "GO(有条件)"
    if re.search(r"不通过|未通过|不合格|驳回|退回", raw):
        return "NO_GO"
    if re.search(r"通过|可以执行", raw):
        return "GO"
    # 非标准判词只留结论词，括号里的论证留给交付件本身。
    head = re.split(r"[（(；;，,]", raw, 1)[0].strip()
    return head[:12] if head else None


NAME_VERDICT_RE = re.compile(
    r"(REJECT|NO[_-]?GO|GO\s*[（(]\s*有条件\s*[)）]|CONDITIONAL[_-]?GO|未定谳)",
    re.I,
)


def _verdict_of_name(name):
    """评审件名本身常常就是判词：plan-v2(R1)—REJECT.md、plan-v7(R7)—GO(有条件).md。

    正文没写 VERDICT 行的时候，判词就只剩名字这一处，别读漏。
    """
    if not isinstance(name, str) or name == "":
        return None
    stem = os.path.basename(name)
    hit = NAME_VERDICT_RE.search(stem)
    if not hit:
        return None
    word = hit.group(1)
    upper = word.upper().replace("-", "_").replace(" ", "")
    if upper in ("REJECT", "NO_GO"):
        return upper
    if upper.startswith("CONDITIONAL") or "有条件" in word:
        return "GO(有条件)"
    if word == "未定谳":
        return "未定谳"
    return "GO"


def _ms_of_iso(text):
    """ISO 文本 -> 毫秒；解析不了返回 None（不猜）。"""
    if not isinstance(text, str) or len(text) < 10:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


STEP_LABELS = {
    "plan": "写 plan",
    "dual": "双精度评审",
    "review": "外审",
    "impl": "实施",
    "report": "批报告",
    "pr": "PR",
}


def stage_digest(cwd, home, at_ms, since_ms=None):
    """What this session's own batch left on disk, step by step.

    Reads the shapes the discipline actually writes:
      .omo/plans/<batch>.md              -> 写 plan
      .omo/plans/<batch>.review.json     -> 双精度两条腿 + 外审 的判定和笔记路径
      .omo/evidence/<batch>/wo*-receipt  -> 实施回执
      .omo/evidence/<batch>/batch-report -> 批报告
    since_ms: 会话开工时刻。早于它 30 分钟以上的产物属于上一轮会话，不能拿来当
    「这批走到第几步」——新会话刚开工还没落盘时，宁可显示「刚开工」，也不拿旧批顶替。
    Returns a JSON string or None.
    """
    if not isinstance(cwd, str) or cwd == "" or not os.path.isdir(cwd):
        return None
    plans_dir = os.path.join(cwd, ".omo", "plans")
    evidence_dir = os.path.join(cwd, ".omo", "evidence")
    steps = {"plan": [], "dual": [], "review": [], "impl": [], "report": [], "pr": []}
    ledger_pending = set()  # 台账明说 pending 的步：文件兜底不许把它画成完成
    batch = ""
    title = None
    best_ms = 0.0

    # 当前批次不能只看最新的 review.json：有的仓 12-09 的 plan 和 evidence 都落地了，
    # review.json 还停在 11-28 那批，只看它就会把整张图钉在旧批上。
    # 这里把 plans 里的 plan、review.json、evidence 目录放一起比时间，谁最新认谁。
    def _batch_of(name):
        stem = name
        for suffix in (".review.json", ".md"):
            if stem.endswith(suffix):
                stem = stem[: -len(suffix)]
                break
        for tail in ("-审核台账", "-立项卡", "-验收台账"):
            pos = stem.find(tail)
            if pos > 0:
                stem = stem[:pos]
        return stem.strip("-_ ")

    candidates = []
    floor_ms = None
    if isinstance(since_ms, (int, float)) and since_ms > 0:
        floor_ms = float(since_ms) - 30 * 60 * 1000  # 开工前 30 分钟的产物仍可能属于本批
    if os.path.isdir(plans_dir):
        for name in os.listdir(plans_dir):
            if not (name.endswith(".md") or name.endswith(".review.json")):
                continue
            path = os.path.join(plans_dir, name)
            try:
                mt = os.path.getmtime(path)
            except OSError:
                continue
            if floor_ms is not None and mt * 1000 < floor_ms:
                continue
            candidates.append((mt, _batch_of(name)))
    if os.path.isdir(evidence_dir):
        for name in os.listdir(evidence_dir):
            path = os.path.join(evidence_dir, name)
            if not os.path.isdir(path):
                continue
            try:
                mt = os.path.getmtime(path)
            except OSError:
                continue
            if floor_ms is not None and mt * 1000 < floor_ms:
                continue
            candidates.append((mt, name))
    candidates.sort(reverse=True)
    if candidates:
        batch = candidates[0][1]
    # evidence 目录常用短名（m-w131、w8-impl），plan 是全名；两边互为前缀就认全名那个。
    if batch != "" and candidates:
        best = ""
        for _mtime, name in candidates:
            if name == batch or name.startswith(batch):
                if len(name) > len(best):
                    best = name
        if best != "":
            batch = best

    # review.json 只认这个批次的，别拿旧批的判定冒充这一批。
    reviews = []
    if os.path.isdir(plans_dir):
        for name in os.listdir(plans_dir):
            if not name.endswith(".review.json"):
                continue
            if batch != "" and _batch_of(name) != batch:
                continue
            path = os.path.join(plans_dir, name)
            try:
                reviews.append((os.path.getmtime(path), path))
            except OSError:
                continue
    reviews.sort(reverse=True)
    picked = None
    for mtime, path in reviews:
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as handle:
                data = json.load(handle)
        except (OSError, ValueError):
            continue
        picked = (mtime, path, data)
        break
    if picked is not None:
        mtime, path, data = picked
        # review.json 里常是短名（m-w131），plans 里是全名；不拿短名覆盖已归一化的批次，
        # 否则 plan 这一步永远对不上文件、显示「没留记录」。
        if batch == "":
            batch = str(data.get("batch") or "")
        gates = data.get("gates") if isinstance(data.get("gates"), dict) else {}
        for leg, step in (("momus", "dual"), ("oracle", "dual"), ("plan_review", "review")):
            gate = gates.get(leg)
            if not isinstance(gate, dict):
                continue
            verdict = gate.get("verdict")
            note = gate.get("note") or gate.get("report")
            name = os.path.basename(str(note)) if note else leg
            stamp = mtime
            if isinstance(note, str) and note != "" and os.path.isfile(note):
                try:
                    stamp = os.path.getmtime(note)
                except OSError:
                    pass
            eng = str(gate.get("engine") or leg)
            # v9：engine_source=declared 才是真实跑模型的引擎名；gate-name 是占位，
            # 如实标注「未登记」，别让看板拿 gate 名冒充执行者。
            if str(gate.get("engine_source") or "") == "declared":
                who = eng
            elif eng == "plan-review":
                who = "plan-review 引擎（未登记）"
            else:
                who = eng + "（未登记）"
            steps[step].append({
                "src": "review-json",
                "name": name,
                "at": _rel_time(stamp * 1000, at_ms),
                "who": who,
                "verdict": _clean_verdict(verdict) or _verdict_of_name(name),
            })
        if batch == "":
            batch = _batch_of(os.path.basename(path))
        plan_path = os.path.join(plans_dir, "%s.md" % batch)
        if not os.path.isfile(plan_path) and os.path.isdir(plans_dir):
            for name in sorted(os.listdir(plans_dir), reverse=True):
                if name.endswith(".md") and _batch_of(name) == batch:
                    plan_path = os.path.join(plans_dir, name)
                    break
        if os.path.isfile(plan_path):
            title = _plan_title(plan_path)
            # 写 plan 的是坐在这条会话里的主控自己，没别的执行者。
            steps["plan"].append({"name": os.path.basename(plan_path), "at": _rel_time(os.path.getmtime(plan_path) * 1000, at_ms), "who": "主控", "verdict": None})

    if not steps["plan"] and batch != "" and os.path.isdir(plans_dir) and "plan" not in ledger_pending:
        for name in sorted(os.listdir(plans_dir), reverse=True):
            if name.endswith(".md") and _batch_of(name) == batch:
                path = os.path.join(plans_dir, name)
                title = _plan_title(path)
                steps["plan"].append({"name": name, "at": _rel_time(os.path.getmtime(path) * 1000, at_ms), "who": "主控", "verdict": None})
                break

    # 批次为空就是「这条会话还没落盘」，不再拿仓里最新的 evidence 目录兜底——
    # 那正是新会话被旧批顶替的来源。

    # v10：先读机器台账 steps.json —— 有它就直取执行者/判词/交付件，不再猜文件名。
    if os.path.isdir(evidence_dir):
        ledger_path = ""
        ledger_mtime = 0.0
        floor_ms = (since_ms - 3600 * 1000) if since_ms else 0
        for name in os.listdir(evidence_dir):
            cand = os.path.join(evidence_dir, name, "steps.json")
            if not os.path.isfile(cand):
                continue
            try:
                mtime = os.path.getmtime(cand) * 1000
            except OSError:
                continue
            if mtime < floor_ms:
                continue
            if mtime > ledger_mtime:
                ledger_mtime = mtime
                ledger_path = cand
        ledger_summary = ""
        ledger_kind = ""
        if ledger_path:
            # 台账必须属于这条会话的仓：~ 下若有同名软链/副本，会拿别处的批冒充本批。
            man = os.path.join(os.path.dirname(ledger_path), "manifest.json")
            if os.path.isfile(man):
                try:
                    mdata = json.loads(open(man, encoding="utf-8", errors="replace").read())
                except (OSError, ValueError):
                    mdata = {}
                mroot = str(mdata.get("cwd") or "").strip()
                if mroot and os.path.realpath(mroot) != os.path.realpath(cwd):
                    ledger_path = ""
                else:
                    ledger_summary = str(mdata.get("summary") or "").strip()[:40]
                    # 轻派单 / 重派单是台账自己声明的：看板要据此决定画不画六步。
                    ledger_kind = str(mdata.get("kind") or "").strip().lower()
        if ledger_path:
            try:
                ledger = json.loads(open(ledger_path, encoding="utf-8", errors="replace").read())
            except (OSError, ValueError):
                ledger = {}
            named = str(ledger.get("batch") or "").strip()
            if named:
                batch = named
            for row in ledger.get("steps") or []:
                if not isinstance(row, dict):
                    continue
                sid = str(row.get("id") or "")
                if sid not in steps:
                    continue
                # pending 行是「这一格还没开工」的声明，不是走到的证据。
                # 把它塞进 items，前端就会把第 5、6 步画成已完成，自己打自己。
                # 同时要记住这一步是「台账明说没开工」，后面文件兜底不许再把它画成完成。
                if str(row.get("status") or "") == "pending":
                    ledger_pending.add(sid)
                    continue
                outs = [str(x) for x in (row.get("outputs") or []) if str(x).strip()]
                stamp_ms = _ms_of_iso(str(row.get("finished_at") or row.get("started_at") or "")) or int(ledger_mtime)
                steps[sid].append({
                    "src": "ledger",
                    "st": str(row.get("status") or ""),
                    # 台账行没写交付件名时，用这一步的中文名，别让前端出现一条无名空白。
                    "name": (_out_name(outs[0]) if outs else "") or STEP_LABELS.get(sid, sid),
                    "at": _rel_time(stamp_ms, at_ms) if stamp_ms else "",
                    "who": _clean_who(row.get("who")) or _clean_who(row.get("model")),
                    "verdict": _clean_verdict(row.get("verdict")) or _verdict_of_name(outs[0] if outs else ""),
                })
            # 台账已判 pending 的步，文件兜底前面可能已经填过，这里回删：
            # 看板宁可显示「刚开工」，也不许把草稿画成已完成。
            for sid in list(ledger_pending):
                steps[sid] = []

    if batch != "" and os.path.isdir(evidence_dir):
        cutoff = at_ms - 72 * 3600 * 1000
        # 只认这一批自己的 evidence 目录：全库扫会把上一批的 pr/report 算到新批头上，
        # 新批刚开工就显示「走到第 6 步」，比读不到更糟。批次名与目录名互为前缀时认。
        roots = []
        exact = os.path.join(evidence_dir, batch)
        if os.path.isdir(exact):
            roots.append(exact)
        else:
            matches = []
            for name in os.listdir(evidence_dir):
                path = os.path.join(evidence_dir, name)
                if os.path.isdir(path) and (batch.startswith(name) or name.startswith(batch)):
                    try:
                        matches.append((os.path.getmtime(path), path))
                    except OSError:
                        continue
            if matches:
                roots.append(max(matches)[1])
        for base in roots:
            for root, subdirs, files in os.walk(base):
                if root[len(base):].count(os.sep) >= 2:
                    subdirs[:] = []
                for name in files:
                    low = name.lower()
                    # wo-*.txt 是派单工单（指令），不是这一步的产物：拿它当交付件会把
                    # 「派了单」说成「做完了」。工单里写了谁执行，去 steps.json 取。
                    if low.startswith("wo-"):
                        continue
                    # 骨架/模板/提示词不是产物：把它们算成这一步，图上就会出现
                    # 「批报告已完成」但下一步还是空白，还带着 (EXEC) 这种人名。
                    if re.search(r"skeleton|template|\btpl\b|placeholder|prompt|dispatch|directive", low):
                        continue
                    if "pr-body" in low or low.startswith("pr.") or "pull-request" in low or "pr-link" in low:
                        step = "pr"
                    elif not low.startswith("wo-") and ((("dual" in low) or ("双精度" in name) or re.search(r"(^|[-_])leg\d+[-_]", low))
                          and not re.search(r"directive|prompt|watcher|dispatch|chain|readme|plan|pre\.txt|err\.txt|reply|send\.txt|hooks", low)):
                        # 双精度两条腿：wo-dual1.txt / dual-*-snapshot / leg4-verdict 都算；
                        # 指令、提示词、看门狗脚本、派单失败日志不算产物。
                        step = "dual"
                    elif not low.startswith("wo-") and (
                          "plan-review" in low or "ext-review" in low or "外审" in name
                          or re.search(r"(rev\d*|review)[-_]?result", low)
                          or re.search(r"(result|verdict)[-_]?rev", low)
                          or re.search(r"plan[-_]?r\d", low)):
                        # 外审产物常叫 plan-r1-r1-codebuddy-xxx.log / ext-review-r1.log，也认。
                        step = "review"
                    elif ("receipt" in low or low.startswith("wo-impl") or low.startswith("wo-exec")
                          or "exec-report" in low or "impl-exec" in low):
                        step = "impl"
                    elif ("wo-report" in low or "batch-report" in low
                          or (("report" in low or "quality" in low or "质量" in name)
                              and not re.search(r"prompt|directive|watcher|readme", low))):
                        step = "report"
                    elif low.startswith("wo-") or low.startswith("wo_"):
                        step = "impl"
                    else:
                        continue
                    path = os.path.join(root, name)
                    try:
                        stamp = os.path.getmtime(path)
                    except OSError:
                        continue
                    if stamp * 1000 < cutoff:
                        continue
                    # 台账说这一步还 pending，就别拿盘上的草稿/回执把它画成已完成。
                    if step in ledger_pending:
                        continue
                    steps[step].append({"src": "file", "name": name, "at": _rel_time(stamp * 1000, at_ms),
                                        "who": _who_of_name(name) or _who_of_file(path) or ("主控" if step == "pr" else None),
                                        "verdict": _clean_verdict(_verdict_of(path)) or _verdict_of_name(name)})

    for key in steps:
        # 台账是权威：同一批里台账条目永远排在前，扫描/旧 json 只补台账没覆盖的步。
        steps[key].sort(key=lambda item: item.get("at") or "", reverse=True)
        steps[key].sort(key=lambda item: item.get("src") != "ledger")
        # 台账条目与文件扫描会撞同一件：同名的留时间新的那条（台账带执行者）。
        seen_names = set()
        kept = []
        for item in steps[key]:
            name = item.get("name") or ""
            if name in seen_names:
                continue
            seen_names.add(name)
            kept.append(item)
        steps[key] = kept[:3]
    if batch == "" and all(len(steps[key]) == 0 for key in steps):
        return None
    if title is None and batch != "":
        title = batch
    return json.dumps({"batch": batch, "title": title, "summary": ledger_summary or "",
                       "kind": ledger_kind, "steps": steps}, ensure_ascii=False)


def collab_lead_detail(path):
    """Detail of one session jsonl from its head+tail windows.

    Returns a dict: header, lifecycle, model, lastActivityAt, origin, firstPrompt.
    """
    detail = {
        "header": {},
        "lifecycle": None,
        "model": None,
        "lastActivityAt": None,
        "origin": None,
        "firstPrompt": None,
        "lastSay": None,
        "stageText": None,
        "lastUser": None,
    }
    try:
        head, tail = read_head_and_tail(path)
    except OSError:
        return detail
    head_record = first_json_object(head)
    if isinstance(head_record, dict):
        detail["header"] = head_record
    tail_records = []
    for line in tail.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            tail_records.append(json.loads(line))
        except ValueError:
            continue
    head_records = []
    for line in head.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            head_records.append(json.loads(line))
        except ValueError:
            continue
    # Lifecycle events span the whole file (886 across 9MB observed), so the
    # tail window usually wins; the head window backstops a quiet session.
    lifecycle = lifecycle_of(tail_records) or lifecycle_of(head_records)
    model = None
    last_activity = None
    for record in tail_records:
        if not isinstance(record, dict):
            continue
        body = record.get("message") if isinstance(record.get("message"), dict) else record
        if isinstance(body.get("model"), str) and body.get("model") != "":
            model = body.get("model")
        stamp = body.get("timestamp")
        if isinstance(stamp, (int, float)):
            iso = iso_of_ms(int(stamp))
            if iso is not None:
                last_activity = iso
        elif isinstance(stamp, str):
            last_activity = iso_of_text(stamp) or last_activity
    origin, first_prompt = first_user_prompt(head_records)
    detail["lastSay"] = clip(last_say_of(tail_records, "assistant"), 300)
    detail["stageText"] = clip(recent_says_of(tail_records, "assistant", 6), 900)
    detail["lastUser"] = clip(last_say_of(tail_records, "user"), 220)
    detail["lifecycle"] = lifecycle
    detail["model"] = clip(model, 80)
    detail["lastActivityAt"] = last_activity
    detail["origin"] = origin
    detail["firstPrompt"] = first_prompt
    return detail


def session_title(header, first_prompt):
    """A label a human can recognise: header title, else the opening prompt."""
    if isinstance(header, dict):
        title = clip(header.get("title"))
        if title:
            return title
    if isinstance(first_prompt, str) and first_prompt.strip() != "":
        head = " ".join(first_prompt.split())
        return head[:56] + ("…" if len(head) > 56 else "")
    if isinstance(header, dict):
        base = os.path.basename((header.get("cwd") or "").rstrip("/"))
        if base:
            return clip(base, 56)
    return None


def collab_section(home, at_ms):
    """Lead session -> worker task edges from senpi-task stores + shard metas.

    Workers come from ~/.omo/agent/projects/*/senpi-task/tasks/*.json, each
    carrying parent_session_id (the authoritative edge). Leads come from the
    union of shard owner_session_id and observed parent_session_id, detailed
    from the matching sessions/*/<ts>_<sessionId>.jsonl head+tail.
    """
    tasks_root = os.path.join(home, OMO_PROJECTS)
    shard_root = os.path.join(home, OMO_SHARDS)
    present = os.path.isdir(tasks_root) or os.path.isdir(shard_root)
    if not present:
        return {"present": False, "truncated": False, "leads": []}

    workers = []
    worker_truncated = False
    parent_ids = set()
    task_files = glob.glob(os.path.join(tasks_root, "*", "senpi-task", "tasks", "*.json"))
    decorated = []
    for path in task_files:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                record = json.load(handle)
        except (OSError, ValueError):
            continue
        if not isinstance(record, dict):
            continue
        decorated.append((os.path.getmtime(path), record))
    decorated.sort(key=lambda pair: pair[0], reverse=True)
    for mtime, record in decorated:
        if len(workers) >= COLLAB_WORKER_CAP:
            worker_truncated = True
            break
        parent = record.get("parent_session_id")
        if isinstance(parent, str) and parent != "":
            parent_ids.add(parent)
        workers.append((mtime, record, parent if isinstance(parent, str) else None))

    lead_ids = set(parent_ids)
    shard_files = glob.glob(os.path.join(shard_root, "p-*.meta.json"))
    for path in shard_files:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                meta = json.load(handle)
        except (OSError, ValueError):
            continue
        owner = meta.get("owner_session_id") if isinstance(meta, dict) else None
        if isinstance(owner, str) and owner != "":
            lead_ids.add(owner)

    # session id -> path index from FILE NAMES only (no content read here).
    sessions_root = os.path.join(home, OMO_SESSIONS)
    session_paths = {}
    recent_ids = set()
    for path in glob.glob(os.path.join(sessions_root, "*", "*.jsonl")):
        stem = os.path.basename(path)
        if not stem.endswith(".jsonl") or "_" not in stem:
            continue
        session_id = stem[:-6].rsplit("_", 1)[-1]
        session_paths[session_id] = path
        try:
            mtime_ms = int(os.path.getmtime(path) * 1000)
        except OSError:
            continue
        # Every session touched inside the window is a lead, workers or not: a
        # human-opened session with no child task used to be invisible, which is
        # exactly the "node-a 开了四五个，你只显示一个" report.
        if at_ms - mtime_ms <= COLLAB_LEAD_WINDOW_MS:
            recent_ids.add(session_id)
    lead_ids |= recent_ids

    leads = []
    midnight = local_midnight_ms(at_ms)
    for session_id in lead_ids:
        path = session_paths.get(session_id)
        detail = collab_lead_detail(path) if path else {
            "header": {},
            "lifecycle": None,
            "model": None,
            "lastActivityAt": None,
            "origin": None,
            "firstPrompt": None,
        }
        header = detail["header"]
        lead_cwd = clip(header.get("cwd"), 160) if isinstance(header, dict) else None
        lifecycle = detail["lifecycle"]
        model = detail["model"]
        last_activity = detail["lastActivityAt"]
        state = None
        waiting_on = {"children": 0, "background": 0, "human": 0}
        if isinstance(lifecycle, dict):
            data = lifecycle.get("data") if isinstance(lifecycle.get("data"), dict) else lifecycle
            raw_state = data.get("state")
            if isinstance(raw_state, dict):
                raw_state = raw_state.get("state")
            if isinstance(raw_state, str) and raw_state != "":
                state = raw_state
            raw_waiting = data.get("waitingOn")
            if isinstance(raw_waiting, dict):
                for key in ("children", "background", "human"):
                    value = raw_waiting.get(key)
                    if isinstance(value, int):
                        waiting_on[key] = value
                    elif isinstance(value, list):
                        waiting_on[key] = len(value)
        mtime_ms = None
        if path is not None:
            try:
                mtime_ms = int(os.path.getmtime(path) * 1000)
            except OSError:
                mtime_ms = None
        if state is None:
            state = "unknown" if path is None else ("running" if (mtime_ms is not None and at_ms - mtime_ms < ACTIVE_WINDOW_MS) else "idle")
        # "Active now" is measured by the file's own heartbeat, not by the
        # lifecycle word: a session whose last write is older than the window is
        # a session nobody is driving (node-a showed 4 open but only 4 written in
        # the last hour, and a three-day-old one kept claiming "running").
        active_now = mtime_ms is not None and (at_ms - mtime_ms) <= COLLAB_ACTIVE_WINDOW_MS
        # A finished session is not active even if the file was touched a minute
        # ago (the last write is often the terminal transition itself).
        if state in ("done", "completed", "exited", "archived"):
            active_now = False
        started_iso = iso_of_text(header.get("timestamp")) if isinstance(header, dict) else None
        started_ms = _ms_of_iso(started_iso)
        leads.append(
            {
                "active": active_now,
                "sessionId": session_id,
                # Title, else the session's own first prompt (a directory name says
                # nothing: two sessions in /home/user both read "user").
                "title": session_title(header, detail["firstPrompt"]),
                "model": model,
                "state": state,
                "cwd": lead_cwd,
                "startedAt": iso_of_text(header.get("timestamp")) if isinstance(header, dict) else None,
                "lastActivityAt": last_activity or (iso_of_ms(mtime_ms) if mtime_ms is not None else None),
                "origin": detail["origin"],
                "firstPrompt": detail["firstPrompt"],
                "lastSay": detail.get("lastSay"),
                "stageText": detail.get("stageText"),
                "stageEvidence": lead_stage_evidence(lead_cwd, at_ms, since_ms=started_ms),
                "digest": stage_digest(lead_cwd, home, at_ms, since_ms=started_ms),
                "lastUser": detail.get("lastUser"),
                "waitingOn": waiting_on,
                "workers": [],
            }
        )
    # Rank leads by activity BEFORE capping: an id-sorted cut would flood the cap
    # with stale October sessions and evict the live lead.
    leads.sort(key=lambda row: row.get("lastActivityAt") or "", reverse=True)
    lead_truncated = len(leads) > COLLAB_LEAD_CAP
    leads = leads[:COLLAB_LEAD_CAP]

    lead_index = {lead["sessionId"]: lead for lead in leads}
    orphan_workers = []
    orphan_truncated = False
    for mtime, record, parent in workers:
        entry = {
            "taskId": clip(record.get("task_id"), 64),
            "name": clip(record.get("name"), 120),
            "category": clip(record.get("category"), 64),
            "model": clip(record.get("model"), 80),
            "status": clip(record.get("status"), 32),
            "residencyState": clip(record.get("residency_state"), 32),
            "executionMode": clip(record.get("execution_mode"), 32),
            "depth": record.get("depth") if isinstance(record.get("depth"), int) else None,
            "startedAt": iso_of_text(record.get("started_at")),
            "terminalAt": iso_of_text(record.get("terminal_at")),
            "lastActivityAt": iso_of_text(record.get("updated_at")) or iso_of_text(record.get("started_at")),
        }
        lead = lead_index.get(parent) if parent is not None else None
        if lead is not None:
            if len(lead["workers"]) >= COLLAB_WORKERS_PER_LEAD:
                orphan_truncated = True
                continue
            lead["workers"].append(entry)
        elif (at_ms - int(mtime * 1000)) < COLLAB_ORPHAN_WINDOW_MS:
            if len(orphan_workers) >= COLLAB_WORKERS_PER_LEAD:
                orphan_truncated = True
                continue
            orphan_workers.append(entry)
    if orphan_workers:
        leads.append(
            {
                "sessionId": "__orphan__",
                "title": "workers with no visible lead",
                "model": None,
                "state": "orphan",
                "cwd": None,
                "startedAt": None,
                "lastActivityAt": None,
                "origin": None,
                "firstPrompt": None,
                "waitingOn": {"children": 0, "background": 0, "human": 0},
                "workers": orphan_workers,
            }
        )
    leads.sort(key=lambda row: row.get("lastActivityAt") or "", reverse=True)
    return {
        "present": True,
        "truncated": bool(worker_truncated or lead_truncated or orphan_truncated),
        "leads": leads,
    }


def session_state(active, failed=False, heartbeat_lost=False):
    if heartbeat_lost:
        return "timeout"
    if failed:
        return "failed"
    if active:
        return "running"
    return "idle"


def read_lines(path, tail_bytes=2 * 1024 * 1024):
    """Read a text file, tailing only when it is large (bounded memory)."""
    size = os.path.getsize(path)
    with open(path, "rb") as handle:
        if size > tail_bytes:
            handle.seek(size - tail_bytes)
            handle.readline()
            blob = handle.read()
            return blob.decode("utf-8", errors="replace").splitlines()
        return handle.read().decode("utf-8", errors="replace").splitlines()


def parse_json_lines(lines):
    out = []
    for line in lines:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


# --------------------------------------------------------------------------- omo
def omo_section(home, at_ms):
    root = os.path.join(home, OMO_SESSIONS)
    files = glob.glob(os.path.join(root, "**", "*.jsonl"), recursive=True)
    files = [(os.path.getmtime(path), path) for path in files if os.path.isfile(path)]
    files.sort(reverse=True)
    sessions = []
    for mtime, path in files[:MAX_SESSIONS]:
        try:
            lines = read_lines(path)
        except OSError:
            continue
        records = parse_json_lines(lines)
        header = records[0] if records else {}
        session_id = header.get("id") if isinstance(header, dict) else None
        if not isinstance(session_id, str) or session_id == "":
            session_id = os.path.basename(path).rsplit("_", 1)[-1].replace(".jsonl", "")
        last_activity = iso_of_text(header.get("timestamp")) if isinstance(header, dict) else None
        title = None
        model = None
        stop = None
        waiting_on = None
        run_active = False
        tokens = 0
        midnight = local_midnight_ms(at_ms)
        for record in records[1:]:
            if not isinstance(record, dict):
                continue
            kind = record.get("type")
            if kind == "session-lifecycle":
                state = record.get("state") if isinstance(record.get("state"), dict) else record
                if isinstance(state, dict):
                    if state.get("runActive") is True:
                        run_active = True
                    if isinstance(state.get("waitingOn"), str) and state.get("waitingOn") != "":
                        waiting_on = clip(state.get("waitingOn"), 80)
                    stamp = iso_of_text(state.get("since"))
                    if stamp is not None:
                        last_activity = stamp
            if kind != "message":
                continue
            body = record.get("message") if isinstance(record.get("message"), dict) else record
            role = body.get("role")
            stamp = body.get("timestamp")
            if isinstance(stamp, (int, float)):
                iso = iso_of_ms(stamp)
                if iso is not None:
                    last_activity = iso
            if role == "user" and title is None:
                content = body.get("content")
                if isinstance(content, str):
                    title = clip(content)
            if role == "assistant":
                if isinstance(body.get("model"), str):
                    model = body.get("model")
                if isinstance(body.get("stopReason"), str):
                    stop = body.get("stopReason")
                usage = body.get("usage") if isinstance(body.get("usage"), dict) else {}
                if isinstance(stamp, (int, float)) and int(stamp) >= midnight:
                    for key in ("totalTokens", "total_tokens", "inputTokens", "input_tokens", "outputTokens", "output_tokens"):
                        value = usage.get(key)
                        if isinstance(value, (int, float)):
                            tokens += int(value)
                            break
        active = (at_ms - int(mtime * 1000)) < ACTIVE_WINDOW_MS or run_active
        failed = stop == "error"
        waiting = waiting_on is not None or stop == "stop"
        state = session_state(active and not failed, failed=failed)
        if waiting and state != "failed":
            state = "waiting"
        entry = {
            "id": session_id,
            "title": title,
            "model": clip(model, 80),
            "startedAt": iso_of_text(header.get("timestamp")) if isinstance(header, dict) else None,
            "lastActivityAt": last_activity or iso_of_ms(int(mtime * 1000)),
            "state": state,
            "stopReason": stop,
            "waitingOn": waiting_on,
            "tokensToday": tokens if tokens > 0 else None,
        }
        sessions.append(entry)
    sessions.sort(key=lambda row: row.get("lastActivityAt") or "", reverse=True)
    return {"present": os.path.isdir(root), "sessions": sessions}


# ---------------------------------------------------------------------- opencode
def opencode_section(home, at_ms):
    path = os.path.join(home, OPENCODE_DB)
    connection = open_ro(path)
    if connection is None:
        return {"present": False, "sessions": []}
    midnight = local_midnight_ms(at_ms)
    rows = safe_query(
        connection,
        "SELECT id,parent_id,title,model,time_created,time_updated,cost,tokens_input,tokens_output "
        "FROM session_v2 WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT %d" % MAX_SESSIONS,
        limit=MAX_SESSIONS,
    )
    if len(rows) == 0:
        rows = safe_query(
            connection,
            "SELECT id,title,model,time_created,time_updated,cost,tokens_input,tokens_output "
            "FROM session_v2 ORDER BY time_updated DESC LIMIT %d" % MAX_SESSIONS,
            limit=MAX_SESSIONS,
        )
    activity = {}
    for row in safe_query(connection, "SELECT session_id,MAX(time_updated) FROM message GROUP BY session_id LIMIT 200", limit=200):
        if row and len(row) >= 2:
            activity[row[0]] = row[1]
    sessions = []
    for row in rows:
        if len(row) < 6:
            continue
        parent = row[1] if len(row) >= 9 else None
        session_id = row[0]
        title = row[2]
        model_raw = row[3]
        created = row[4]
        updated = row[5]
        if len(row) >= 9:
            tokens_input, tokens_output = row[7], row[8]
        else:
            tokens_input = tokens_output = None
        last = activity.get(session_id) or updated
        active = isinstance(last, (int, float)) and (at_ms - int(last)) < ACTIVE_WINDOW_MS
        model = None
        parsed = json_column(model_raw)
        if isinstance(parsed, dict) and isinstance(parsed.get("id"), str):
            model = parsed.get("id")
        elif isinstance(model_raw, str) and model_raw != "" and parsed is None:
            model = model_raw
        derived = safe_query(
            connection,
            "SELECT data FROM message WHERE session_id=? ORDER BY time_updated DESC LIMIT 4",
            (session_id,),
            limit=4,
        )
        stop = None
        for (data,) in derived:
            body = json_column(data) or {}
            if body.get("role") != "assistant":
                continue
            if model is None and isinstance(body.get("model"), str):
                model = body.get("model")
            if isinstance(body.get("stopReason"), str):
                stop = body.get("stopReason")
            break
        tokens_today = 0
        if isinstance(created, (int, float)) and int(created) >= midnight:
            for value in (tokens_input, tokens_output):
                if isinstance(value, (int, float)):
                    tokens_today += int(value)
        failed = stop == "error"
        state = session_state(active and not failed, failed=failed)
        if stop == "stop" and state != "failed":
            state = "waiting"
        sessions.append(
            {
                "id": session_id,
                "title": clip(title),
                "model": clip(model, 80),
                "startedAt": iso_of_ms(created),
                "lastActivityAt": iso_of_ms(last),
                "state": state,
                "stopReason": stop,
                "waitingOn": "stopReason=stop" if stop == "stop" else None,
                "tokensToday": tokens_today if tokens_today > 0 else None,
            }
        )
    connection.close()
    sessions.sort(key=lambda row: row.get("lastActivityAt") or "", reverse=True)
    return {"present": True, "sessions": sessions}


# ------------------------------------------------------------------------ zcode
def zcode_section(home, at_ms):
    path = os.path.join(home, ZCODE_DB)
    connection = open_ro(path)
    if connection is None:
        return {"present": False, "sessions": []}
    midnight = local_midnight_ms(at_ms)
    rows = safe_query(
        connection,
        "SELECT id,title,time_created,time_updated,time_archived FROM session ORDER BY time_updated DESC LIMIT %d" % MAX_SESSIONS,
        limit=MAX_SESSIONS,
    )
    if len(rows) == 0:
        rows = safe_query(connection, "SELECT id,title,time_created,time_updated FROM session ORDER BY time_updated DESC LIMIT %d" % MAX_SESSIONS, limit=MAX_SESSIONS)
    usage = {}
    today_tokens = {}
    for row in safe_query(
        connection,
        "SELECT session_id,model_id,status,started_at,finish_reason,input_tokens,output_tokens FROM model_usage ORDER BY started_at DESC LIMIT 400",
        limit=400,
    ):
        if not row or len(row) < 7:
            continue
        session_id, model_id, status, started_at, finish_reason, tokens_in, tokens_out = row[:7]
        if session_id not in usage:
            usage[session_id] = (model_id, status, started_at, finish_reason)
        if isinstance(started_at, (int, float)) and int(started_at) >= midnight:
            total = today_tokens.get(session_id, 0)
            for value in (tokens_in, tokens_out):
                if isinstance(value, (int, float)):
                    total += int(value)
            today_tokens[session_id] = total
    presence = {}
    for row in safe_query(connection, "SELECT session_id,process_id FROM session_runtime_presence LIMIT 400", limit=400):
        if row and len(row) >= 2:
            presence[row[0]] = row[1]
    sessions = []
    for row in rows:
        if len(row) < 4:
            continue
        session_id, title, created, updated = row[0], row[1], row[2], row[3]
        archived = row[4] if len(row) >= 5 else None
        model_id, status, started_at, finish_reason = usage.get(session_id, (None, None, None, None))
        pid = presence.get(session_id)
        alive = pid_alive(pid)
        heartbeat_lost = False
        active = False
        if status == "running":
            stale = isinstance(started_at, (int, float)) and (at_ms - int(started_at)) > HEARTBEAT_MS
            heartbeat_lost = (not alive) or stale
            active = not heartbeat_lost
        elif isinstance(updated, (int, float)) and (at_ms - int(updated)) < ACTIVE_WINDOW_MS and archived is None:
            active = True
        failed = status == "error"
        state = session_state(active and not failed, failed=failed, heartbeat_lost=heartbeat_lost)
        sessions.append(
            {
                "id": session_id,
                "title": clip(title),
                "model": clip(model_id, 80),
                "startedAt": iso_of_ms(created),
                "lastActivityAt": iso_of_ms(updated),
                "state": state,
                "stopReason": finish_reason if failed else None,
                "waitingOn": None,
                "tokensToday": today_tokens.get(session_id) or None,
            }
        )
    if len(sessions) > MAX_SESSIONS:
        sessions = sessions[:MAX_SESSIONS]
    sessions.sort(key=lambda row: row.get("lastActivityAt") or "", reverse=True)
    presence_pids = [int(pid) for pid in presence.values() if isinstance(pid, (int, float))]
    running_since = None
    for model_id, status, started_at, finish_reason in usage.values():
        if status == "running" and isinstance(started_at, (int, float)):
            running_since = int(started_at) if running_since is None else min(running_since, int(started_at))
    section = {"present": True, "sessions": sessions, "presencePids": presence_pids[:80]}
    if running_since is not None:
        section["runningSince"] = running_since
    connection.close()
    return section


# ---------------------------------------------------------------------------
# Campaign ledger (作战全景图): the OMO 主控台账 markdown tables, turned into the
# six-step execution-discipline state machine the owner actually walks:
# plan -> 双精度 -> 外审 -> 实施 -> 批报告审核 -> 提交 PR.
# Nothing is invented: a stage without a ledger row stays "pending", and the
# issue counters only carry numbers the ledger itself spelled out (P0/P1/P2).
# ---------------------------------------------------------------------------

LEDGER_GLOB = "project/report/*主控台账*.md"
LEDGER_BATCHES = 3
# 有的机器不写「主控台账」，但会落 启动提示词 / 质量报告 / 交接文档。那就别装
# 看不见它：按这些文件的落盘时间给出一条「推断批次」，明确标 inferred，页面只
# 展示产物、不编六段状态。
EVIDENCE_GLOBS = (
    "project/report/*启动提示词*.md",
    "project/report/*质量报告*.md",
    "project/report/*交接文档*.md",
)
EVIDENCE_HOURS = 48
EVIDENCE_FILES = 5

STAGES = [
    ("plan", "写 plan（首版）"),
    ("dual", "双精度评审"),
    ("review", "外审（拿 GO）"),
    ("implement", "实施"),
    ("report", "批报告审核"),
    ("pr", "提交 PR"),
]
# 会话 digest 的步名与台账的步名有一处不同：impl vs implement。
DIGEST_STAGE_IDS = {"plan": "plan", "dual": "dual", "review": "review", "impl": "implement", "report": "report", "pr": "pr"}

RULES = [
    ("report", re.compile(r"批报告|报告外审|报告\s*R\d|batch-report|report-draft")),
    ("pr", re.compile(r"PR\s*#|pull request|交付链|落远端|推送远端")),
    ("implement", re.compile(r"实施|WO-\d|\bW[1-4]\b|落层")),
    ("review", re.compile(r"外审|看门狗|\bR\d\b")),
    ("dual", re.compile(r"双精度|dual")),
    ("revise", re.compile(r"整改|修订|修订单|补丁")),
    ("plan", re.compile(r"plan|首版")),
]
ENGINES = re.compile(
    r"claude|doubao|豆包|codebuddy|codex|opencode|ocx|agy|gemini|hydrogen|mcode|luna|sonnet|gpt|看门狗|主控|子智能体|light|heavy",
    re.I,
)
TIME_CELL = re.compile(r"^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|\d{1,2}月\d{1,2}日|#?\d+\s*$)")
SEV_BEFORE = re.compile(r"P([0-3])\s*(?:[×xX*]\s*(\d+)|=\s*(\d+))")
SEV_AFTER = re.compile(r"(\d+)\s*[×xX*]\s*P([0-3])")
RUNNING = re.compile(r"在飞|进行中|在跑|收单中|派发中|开工中|等回单|盯梢|送审")
DONE = re.compile(r"完成|成功|rc\s*=\s*0|VERDICT:\s*GO|已合入|merged|闭环|落地|收讫|定稿|全绿|收官|三件齐|GO")
FAILED = re.compile(r"停线|终止|已停|已死|硬死|CHAIN_DEAD|超时|timeout|受阻")
REJECT = re.compile(r"REJECT")
PRNUM = re.compile(r"PR\s*#?\s*(\d{2,5})|!(\d{2,5})")
PRURL = re.compile(r"https?://(?:www\.)?(?:github|gitcode)\.com/[\w.\-]+/[\w.\-]+/pull/(\d+)")
DURATION = re.compile(r"(\d{2,5})\s*s\b|(\d{1,3})\s*min")
OWNER_GO = re.compile(r"owner|授权|裁定|启动令")
AT = re.compile(r"(\d{4}-\d{2}-\d{2})|(\d{1,2}:\d{2})")


def ledger_clip(text, limit=240):
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def strip_md(text):
    return re.sub(r"[*`]", "", text).strip()


def clean_text(text):
    """The ledger's words without markdown emphasis (never a rewrite)."""
    return strip_md(re.sub(r"\s+", " ", text))


def stage_of(text):
    for name, pattern in RULES:
        if pattern.search(text):
            return name
    return None


def status_of(text):
    if FAILED.search(text):
        return "stopped"
    if REJECT.search(text):
        return "rejected"
    if RUNNING.search(text):
        return "running"
    if DONE.search(text):
        return "done"
    return "unknown"


def findings_of(text):
    out = {"p0": 0, "p1": 0, "p2": 0, "p3": 0}
    for severity, times, equals in SEV_BEFORE.findall(text):
        out["p%d" % int(severity)] += int(times or equals or 1)
    for times, severity in SEV_AFTER.findall(text):
        out["p%d" % int(severity)] += int(times)
    return out


def executor_of(text):
    """The cell that names who ran the step — never a path, a log or a time."""
    cells = [strip_md(part) for part in re.split(r"｜|\|", text)]
    cells = [cell for cell in cells if len(cell) >= 3 and not cell.startswith("/") and ".log" not in cell and not re.match(r"^\d", cell)]
    strong = re.compile(r"CLI|直派|worker|看门狗|子智能体|ocx|bash_\d+", re.I)
    status = re.compile(r"^(完成|在飞|进行|停|已|未|超时|派|收单|结果|\d)")
    for cell in cells:
        if strong.search(cell) and not status.match(cell):
            return ledger_clip(cell, 40)
    anchored = re.compile(r"^(claude|doubao|豆包|codebuddy|codex|opencode|ocx|agy|gemini|hydrogen|mcode|luna|sonnet|gpt|看门狗|子智能体|light|heavy)", re.I)
    for cell in cells:
        if anchored.match(cell):
            return ledger_clip(cell, 34)
    return None


def duration_of(text):
    total = 0
    for seconds, minutes in DURATION.findall(text):
        total += int(seconds or 0) + int(minutes or 0) * 60
    return total or None


def table_rows(lines):
    rows = []
    in_dispatch = False
    for line in lines:
        if line.startswith("#"):
            heading = line.strip("# ").strip()
            in_dispatch = "派单" in heading or "流水" in heading
            continue
        if not in_dispatch or not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) < 3:
            continue
        if set("".join(cells)) <= set("-: "):
            continue
        if cells[0] in ("时点", "#", "遍", "项", "票") or cells[0].startswith("---"):
            continue
        if not TIME_CELL.match(cells[0]) and not re.search(r"\d", cells[0]):
            continue
        rows.append(cells)
    return rows


def entry_of(text, at, entries):
    stage = stage_of(text)
    if stage is None:
        return None
    return {
        "stage": stage,
        "at": at,
        "text": ledger_clip(clean_text(text), 300),
        "status": status_of(text),
        "findings": findings_of(text),
        "executor": executor_of(text) if at is not None else None,
        "durationSec": duration_of(text),
        "urls": PRURL.findall(text),
        "prs": [int(a or b) for a, b in PRNUM.findall(text) if (a or b)],
        "ownerGo": bool(re.search(r"owner", text, re.I)) and "GO" in text,
    }


def parse(path):
    lines = [line.rstrip("\n") for line in open(path, encoding="utf-8", errors="replace")]
    entries = []
    for cells in table_rows(lines):
        entry = entry_of(" ｜ ".join(cells), cells[0], entries)
        if entry is not None:
            entries.append(entry)
    for line in lines:
        if re.match(r"^#{2,4} ", line) is None:
            continue
        text = re.sub(r"^#{2,4}\s*", "", line).strip()
        text = re.sub(r"^§[\d.]+\s*", "", text)
        entry = entry_of(text, None, entries)
        if entry is None:
            continue
        entry["text"] = ledger_clip(clean_text(text), 220)
        entries.append(entry)
    verdicts = []
    for line in lines:
        text = line.strip()
        if text == "" or text.startswith("#") or text.startswith("|"):
            continue
        found = findings_of(text)
        if sum(found.values()) == 0:
            continue
        stage = stage_of(text)
        if stage is None:
            continue
        verdicts.append({"stage": stage, "findings": found})
    stages = []
    for name, label in STAGES:
        mine = [entry for entry in entries if entry["stage"] == name]
        findings = {"p0": 0, "p1": 0, "p2": 0, "p3": 0}
        for entry in mine:
            for key, value in entry["findings"].items():
                findings[key] = max(findings[key], value)
        for verdict in verdicts:
            if verdict["stage"] != name:
                continue
            for key, value in verdict["findings"].items():
                findings[key] = max(findings[key], value)
        # The ledger is chronological: the last row of a stage is its truth.
        status = "pending"
        if mine:
            status = mine[-1]["status"]
        seconds = [entry["durationSec"] for entry in mine if entry["durationSec"]]
        # The ledger names its rounds "R1"/"R2"/…; the highest number it spelled
        # out for this stage is the round count. A stage with rows but no R token
        # reads 1 (it happened, the ledger just did not number it).
        rounds = 0
        for entry in mine:
            for hit in re.findall(r"(?<![A-Za-z0-9])R(\d{1,2})(?![0-9])", entry["text"]):
                rounds = max(rounds, int(hit))
        for verdict in verdicts:
            if verdict["stage"] != name:
                continue
            for hit in re.findall(r"(?<![A-Za-z0-9])R(\d{1,2})(?![0-9])", verdict.get("text") or ""):
                rounds = max(rounds, int(hit))
        if rounds == 0 and mine:
            rounds = 1
        stages.append(
            {
                "id": name,
                "label": label,
                "status": status,
                "rows": len(mine),
                "rounds": rounds,
                "findings": findings,
                "executors": sorted({entry["executor"] for entry in mine if entry["executor"]})[:3],
                "at": next((entry["at"] for entry in mine if entry["at"]), None),
                "spentSec": sum(seconds) if seconds else None,
                "evidence": (mine[-1]["text"] if mine else None),
                "urls": sorted({url for entry in mine for url in entry["urls"]}),
                "ownerGo": any(entry["ownerGo"] for entry in mine),
            }
        )
    revise = [{"at": entry["at"], "text": entry["text"], "status": entry["status"]} for entry in entries if entry["stage"] == "revise"]
    current = None
    for stage in stages:
        if stage["status"] == "running":
            current = stage["id"]
    if current is None:
        touched = [stage["id"] for stage in stages if stage["status"] != "pending"]
        current = touched[-1] if touched else "plan"
    prs = []
    for stage in stages:
        for url in stage["urls"]:
            prs.append({"number": int(url), "url": url})
    known = {int(url): url for entry in entries for url in entry.get("urls", [])}
    for entry in entries:
        for number in entry.get("prs", []):
            prs.append({"number": number, "url": known.get(number)})
    prs = list({(item["number"], item["url"]): item for item in prs}.values())[:8]
    return {
        "file": path,
        "batch": re.sub(r"-(主控)?台账.*$", "", os.path.basename(path)),
        "stages": stages,
        "revise": revise[:12],
        "current": current,
        "prs": prs[:8],
        "rows": len(entries),
    }




STEPS_GLOBS = (
    "dev/*/.omo/evidence/*/steps.json",
    "project/*/.omo/evidence/*/steps.json",
    "project/*/*/.omo/evidence/*/steps.json",
    "mnt/data2t/migrated/dev/*/.omo/evidence/*/steps.json",
)
STEPS_HOURS = 48


def steps_batches(home, at_ms):
    """还挂着 running 步的批，从 steps.json 直读 —— 台账没写的「跑了多久」只有这里算得出。

    作战全景原来只读手写台账：批跑了三个小时，台账里可能一个字都没写，看板上
    就是零耗时、零告警。steps.json 有 started_at，running 步的耗时按「现在 - 起点」
    算，超预算才标得出来（标归标，不催单、不杀进程）。
    """
    newest = {}
    for pattern in STEPS_GLOBS:
        for path in glob.glob(os.path.join(home, pattern)):
            try:
                mtime_ms = int(os.path.getmtime(path) * 1000)
            except OSError:
                continue
            if at_ms - mtime_ms > STEPS_HOURS * 3600000:
                continue
            try:
                data = json.loads(open(path, encoding="utf-8", errors="replace").read())
            except (OSError, ValueError):
                continue
            rows = [row for row in (data.get("steps") or []) if isinstance(row, dict)]
            if not rows:
                continue
            name = str(data.get("batch") or "").strip() or os.path.basename(os.path.dirname(path))
            if name == "":
                continue
            prior = newest.get(name)
            if prior is None or mtime_ms > prior[0]:
                newest[name] = (mtime_ms, path, rows)
    out = []
    for name, (mtime_ms, path, rows) in sorted(newest.items(), key=lambda item: -item[1][0]):
        by_stage = {}
        for row in rows:
            raw = str(row.get("id") or "")
            if raw == "":
                continue
            by_stage[DIGEST_STAGE_IDS.get(raw, raw)] = row
        stages = []
        current = None
        for stage_id, label in STAGES:
            row = by_stage.get(stage_id)
            status = "pending"
            spent = None
            who = None
            at_text = None
            if row is not None:
                raw_status = str(row.get("status") or "")
                status = "running" if raw_status == "running" else ("done" if raw_status == "done" else "unknown")
                start = _ms_of_iso(row.get("started_at"))
                end = _ms_of_iso(row.get("finished_at"))
                if start is not None:
                    stop = end if end is not None else (at_ms if status == "running" else None)
                    if stop is not None and stop >= start:
                        spent = (stop - start) / 1000.0
                who = row.get("who") if isinstance(row.get("who"), str) else None
                at_text = row.get("finished_at") or row.get("started_at")
            if status == "running":
                current = stage_id
            stages.append({
                "id": stage_id,
                "label": label,
                "status": status,
                "rows": 1 if row is not None else 0,
                "rounds": 1 if row is not None else 0,
                "findings": {"p0": 0, "p1": 0, "p2": 0, "p3": 0},
                "executors": [who] if who else [],
                "at": at_text,
                "spentSec": spent,
                "evidence": os.path.relpath(path, home) if path.startswith(home) else path,
                "urls": [],
                "ownerGo": False,
            })
        # 没有 running 步的批不进全景：它是历史，是台账的活。
        if current is None:
            continue
        out.append({
            "file": os.path.basename(path),
            "batch": name,
            "stages": stages,
            "revise": [],
            "current": current,
            "prs": [],
            "rows": len(rows),
            "inferred": True,
            "evidence": [os.path.relpath(path, home) if path.startswith(home) else path],
            "updatedAt": iso_of_ms(mtime_ms),
            "ageHours": round((at_ms - mtime_ms) / 3600000.0, 1),
        })
    return out


def digest_batches(collab, at_ms):
    """会话 digest 就是这一批的六步台账：主控没写 md 时，campaign 从这里补齐。

    只补 48 小时内还有动静的批，标 inferred，明说它不是手写台账。
    """
    digest_to_stage = {}
    for key, stage_id in DIGEST_STAGE_IDS.items():
        digest_to_stage.setdefault(stage_id, key)
    out = []
    for lead in (collab or {}).get("leads") or []:
        if not isinstance(lead, dict):
            continue
        digest = lead.get("digest")
        if isinstance(digest, str):
            try:
                digest = json.loads(digest)
            except ValueError:
                digest = None
        if not isinstance(digest, dict):
            continue
        batch = str(digest.get("batch") or "").strip()
        if batch == "":
            continue
        steps = digest.get("steps") if isinstance(digest.get("steps"), dict) else {}
        stamp_ms = _ms_of_iso(lead.get("lastActivityAt") or "") or at_ms
        age = round((at_ms - stamp_ms) / 3600000.0, 1)
        if age > 48:
            continue
        stages = []
        last_touched = None
        running = None
        for stage_id, label in STAGES:
            items = steps.get(digest_to_stage.get(stage_id, stage_id)) or []
            head = items[0] if isinstance(items, list) and items and isinstance(items[0], dict) else None
            if head is None:
                status = "pending"
            elif str(head.get("st") or "") == "running":
                status = "running"
                running = stage_id
            else:
                status = "done"
            if status != "pending":
                last_touched = stage_id
            stages.append({
                "id": stage_id,
                "label": label,
                "status": status,
                "rows": 1 if head else 0,
                "rounds": 1 if head else 0,
                "findings": {"p0": 0, "p1": 0, "p2": 0, "p3": 0},
                "executors": [head.get("who")] if head and head.get("who") else [],
                "at": (head.get("at") if head else None),
                "spentSec": None,
                "evidence": (head.get("name") if head else None),
                "urls": [],
                "ownerGo": False,
            })
        out.append({
            "batch": batch,
            "file": batch,
            "current": running or last_touched or "plan",
            "rows": sum(1 for stage in stages if stage["rows"]),
            "stages": stages,
            "revise": [],
            "prs": [],
            "inferred": True,
            "source": "session-digest",
            "title": digest.get("title"),
            "kind": digest.get("kind") or "",
            "updatedAt": iso_of_ms(int(stamp_ms)),
            "ageHours": age,
        })
    out.sort(key=lambda row: row.get("updatedAt") or "", reverse=True)
    # 同一批在多台机/多条会话里都可能有 digest：只留最新的一条。
    seen = set()
    kept = []
    for row in out:
        if row["batch"] in seen:
            continue
        seen.add(row["batch"])
        kept.append(row)
    return kept[:6]


def evidence_section(home, at_ms):
    """No 主控台账 on this machine: still report what it dropped, as an inferred batch."""
    fresh = []
    for pattern in EVIDENCE_GLOBS:
        for path in glob.glob(os.path.join(home, pattern)):
            if not os.path.isfile(path):
                continue
            try:
                mtime = os.path.getmtime(path)
            except OSError:
                continue
            age_hours = (at_ms - mtime * 1000) / 3600000.0
            if age_hours <= EVIDENCE_HOURS:
                fresh.append((mtime, path))
    if len(fresh) == 0:
        return None
    fresh.sort(reverse=True)
    newest_mtime, newest_path = fresh[0]
    evidence = []
    for mtime, path in fresh[:EVIDENCE_FILES]:
        evidence.append("%s｜%s" % (time.strftime("%m-%d %H:%M", time.localtime(mtime)), os.path.basename(path)))
    return {
        "batch": os.path.basename(newest_path)[:80],
        "file": os.path.basename(newest_path),
        "current": "unknown",
        "rows": 0,
        "stages": [],
        "revise": [],
        "prs": [],
        "inferred": True,
        "evidence": evidence,
        "updatedAt": iso_of_ms(int(newest_mtime * 1000)),
        "ageHours": round((at_ms - newest_mtime * 1000) / 3600000.0, 1),
    }


def ledger_section(home, at_ms):
    """Read the newest 主控台账 files and hand back their state machine."""
    paths = glob.glob(os.path.join(home, LEDGER_GLOB))
    paths = [path for path in paths if os.path.isfile(path)]
    batches = []
    if len(paths) == 0:
        # 没有台账不等于这台机没干活：有 48 小时内的产物就按产物报一条推断批次。
        inferred = evidence_section(home, at_ms)
        if inferred is not None:
            batches.append(inferred)
    else:
        paths.sort(key=os.path.getmtime, reverse=True)
        for path in paths[:LEDGER_BATCHES]:
            try:
                parsed = parse(path)
            except Exception as error:  # a broken ledger must not sink the probe
                batches.append({"batch": os.path.basename(path), "error": str(error)[:120], "stages": []})
                continue
            parsed["file"] = os.path.basename(path)
            parsed["updatedAt"] = iso_of_ms(int(os.path.getmtime(path) * 1000))
            parsed["ageHours"] = round((at_ms - os.path.getmtime(path) * 1000) / 3600000.0, 1)
            batches.append(parsed)
    # steps.json 里还在跑的批补在后面：台账没写的那一截，画面也不能空着。
    have = {str(item.get("batch") or "") for item in batches}
    for row in steps_batches(home, at_ms):
        if row["batch"] in have:
            continue
        batches.append(row)
        have.add(row["batch"])
    if not batches:
        return {"present": False, "batches": []}
    return {"present": True, "batches": batches[:LEDGER_BATCHES + 3]}


def build_report(engines, machine, scan, at_ms, collab=None, ledger=None):
    for section in engines.values():
        if len(section.get("sessions", [])) > MAX_SESSIONS:
            section["sessions"] = section["sessions"][:MAX_SESSIONS]
    if collab is None:
        collab = {"present": False, "truncated": False, "leads": []}
    if ledger is None:
        ledger = {"present": False, "batches": []}
    report = {
        "schema": 1,
        "machine": machine,
        "generatedAt": iso_of_ms(at_ms),
        "engines": engines,
        "collab": collab,
        "ledger": ledger,
        "processScan": [{"pid": entry["pid"], "exe": entry["exe"]} for entry in scan[:PROCESS_CAP]],
        "truncated": False,
    }
    while len(json.dumps(report, separators=(",", ":")).encode("utf-8")) > OUTPUT_CAP:
        longest = None
        longest_len = 0
        for name, section in engines.items():
            count = len(section.get("sessions", []))
            if count > longest_len:
                longest, longest_len = name, count
        if longest is None or longest_len == 0:
            break
        engines[longest]["sessions"].pop()
        report["truncated"] = True
    # 手写台账常落后半天：会话 digest 里同一批的六步是更新的，按批号补齐，别覆盖台账。
    digest_rows = digest_batches(report["collab"], at_ms)
    if digest_rows:
        # 有细颗粒的批号以后，那些按「提示词/质量报告」粗推断的 .md 行就是重复噪声。
        kept_ledger = [
            item for item in report["ledger"].get("batches") or []
            if not (item.get("inferred") and str(item.get("batch") or "").endswith(".md"))
        ]
        have = {str(item.get("batch") or "") for item in kept_ledger}
        extra = [row for row in digest_rows if row["batch"] not in have]
        report["ledger"]["batches"] = extra + kept_ledger
        report["ledger"]["present"] = True
    # The ledgers are the last thing to give: drop the oldest batch, never the
    # current one, if the payload is still over the cap.
    batches = report["ledger"].get("batches") or []
    while len(json.dumps(report, separators=(",", ":")).encode("utf-8")) > OUTPUT_CAP and len(batches) > 1:
        batches.pop()
        report["truncated"] = True
    return report


def selftest(argv):
    checks = []
    home = tempfile.mkdtemp(prefix="agent-status-probe-")
    secret = "sk-selftest-do-not-leak-0123456789"
    prompt_text = "selftest conversation text"
    try:
        os.makedirs(os.path.join(home, os.path.dirname(OPENCODE_DB)), exist_ok=True)
        auth = os.path.join(home, ".local", "share", "opencode", "auth.json")
        with open(auth, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"token": secret}))
        rollout_dir = os.path.join(home, ".zcode", "cli", "rollout")
        os.makedirs(rollout_dir, exist_ok=True)
        rollout = os.path.join(rollout_dir, "model-io-sess_selftest.jsonl")
        with open(rollout, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"request": secret}) + "\n")

        connection = sqlite3.connect(os.path.join(home, OPENCODE_DB))
        connection.execute("CREATE TABLE session_v2 (id TEXT, parent_id TEXT, title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, cost REAL, tokens_input INTEGER, tokens_output INTEGER)")
        connection.execute("CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)")
        at = 1_796_000_000_000
        connection.execute("INSERT INTO session_v2 VALUES ('s1',NULL,'probe selftest session',NULL,?,?,?,?,?)", (at - 3000, at - 1000, 0, 120, 30))
        connection.execute("INSERT INTO message VALUES ('m1','s1',?,?,?)", (at - 1000, at - 1000, json.dumps({"role": "assistant", "model": "selftest-model", "stopReason": "stop"})))
        connection.commit()
        connection.close()
        before = (os.path.getmtime(auth), os.path.getsize(auth), os.path.getsize(rollout))

        os.makedirs(os.path.join(home, OMO_SESSIONS, "slug"), exist_ok=True)
        omo = os.path.join(home, OMO_SESSIONS, "slug", "2026-12-02T10-00-00Z_omo-selftest.jsonl")
        with open(omo, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"type": "session", "version": 3, "id": "omo-selftest", "timestamp": "2026-12-02T10:00:00.000Z", "cwd": "/tmp"}) + "\n")
            handle.write(json.dumps({"type": "message", "inputSource": "interactive", "message": {"role": "user", "content": [{"type": "text", "text": "secret prompt " + prompt_text}], "timestamp": at - 5000}}) + "\n")
            handle.write(json.dumps({"type": "message", "message": {"role": "assistant", "stopReason": "error", "model": "selftest", "timestamp": at - 4000}}) + "\n")
            handle.write(json.dumps({"type": "custom", "customType": "session-lifecycle", "data": {"state": "running"}}) + "\n")
            handle.write(json.dumps({"type": "custom", "customType": "session-lifecycle", "data": {"state": "done"}}) + "\n")

        os.makedirs(os.path.join(home, OMO_PROJECTS, "proj-a", "senpi-task", "tasks"), exist_ok=True)
        task = os.path.join(home, OMO_PROJECTS, "proj-a", "senpi-task", "tasks", "st_selftest.json")
        with open(task, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({
                "task_id": "st_selftest", "name": "selftest-worker", "category": "quick",
                "status": "completed", "residency_state": "disposed", "execution_mode": "in-process",
                "depth": 1, "model": "selftest-model", "parent_session_id": "omo-selftest",
                "root_session_id": "omo-selftest", "created_at": "2026-12-02T10:00:00.000Z",
                "started_at": "2026-12-02T10:00:00.000Z", "terminal_at": "2026-12-02T10:01:00.000Z",
                "updated_at": "2026-12-02T10:01:00.000Z",
            }))

        engines = {
            "omo": omo_section(home, at),
            "opencode": opencode_section(home, at),
            "zcode": zcode_section(home, at),
        }
        collab = collab_section(home, at)
        report = build_report(engines, "selftest", scan_processes(), at, collab=collab)
        collab_leads = report["collab"]["leads"]
        collab_lead = next((row for row in collab_leads if row["sessionId"] == "omo-selftest"), None)
        checks.append(("collab-worker-edge", collab_lead is not None and [w["taskId"] for w in collab_lead["workers"]] == ["st_selftest"]))
        checks.append(("collab-lead-started", collab_lead is not None and collab_lead["startedAt"] == "2026-12-02T10:00:00.000Z"))
        # A small session file must be read whole: the closing lifecycle record
        # ("done") sits in the last line and a truncated head window loses it.
        checks.append(("collab-lead-final-state", collab_lead is not None and collab_lead["state"] == "done"))
        checks.append(("collab-lead-origin", collab_lead is not None and collab_lead["origin"] == "interactive" and (collab_lead["firstPrompt"] or "").startswith("secret prompt")))
        checks.append(("collab-caps-shape", isinstance(report["collab"]["truncated"], bool) and len(collab_leads) <= COLLAB_LEAD_CAP))
        absent = collab_section(os.path.join(home, "no", "such", "home"), at)
        checks.append(("collab-absent-named", absent == {"present": False, "truncated": False, "leads": []}))
        body = json.dumps(report, separators=(",", ":"))
        checks.append(("json-single", body.startswith("{") and body.endswith("}")))
        checks.append(("secret-absent", secret not in body and "sk-selftest" not in body))
        checks.append(("auth-untouched", os.path.exists(auth)))
        checks.append(("opencode-present", report["engines"]["opencode"]["present"] is True))
        checks.append(("omo-session-shape", set(report["engines"]["omo"]["sessions"][0]) >= {"id", "state", "lastActivityAt"}))
        checks.append(("title-cap", all(len(row.get("title") or "") <= TITLE_MAX for section in report["engines"].values() for row in section["sessions"])))
        checks.append(("process-keys", all(set(entry) == {"pid", "exe"} for entry in report["processScan"])))
        checks.append(("body-cap", len(body.encode("utf-8")) <= OUTPUT_CAP))
        after = (os.path.getmtime(auth), os.path.getsize(auth), os.path.getsize(rollout))
        checks.append(("no-user-write", before == after))
        checks.append(("engine-exe-match", engine_process_present([{"pid": 1, "exe": "opencode"}], "opencode")))
        checks.append(("pid-alive-shape", pid_alive(None) is False))
        # 看板 digest：判词可以只写在评审件名上（plan-v2(R1)—REJECT.md 这种），
        # 台账里的 who 会写成 master，台账行也可能没有交付件名。
        digest_home = os.path.join(home, "digest")
        cwd_d = os.path.join(digest_home, "repo")
        plans_d = os.path.join(cwd_d, ".omo", "plans")
        evidence_d = os.path.join(cwd_d, ".omo", "evidence", "ut-fix-wave")
        os.makedirs(plans_d)
        os.makedirs(evidence_d)
        with open(os.path.join(plans_d, "ut-fix-wave.md"), "w", encoding="utf-8") as handle:
            handle.write("# ut-fix-wave\n")
        with open(os.path.join(evidence_d, "plan-v2(R1)—REJECT.md"), "w", encoding="utf-8") as handle:
            handle.write("评审意见正文，没有 VERDICT 行。\n")
        with open(os.path.join(evidence_d, "plan-v7(R7)—GO(有条件).md"), "w", encoding="utf-8") as handle:
            handle.write("外审正文，也没有判词行。\n")
        with open(os.path.join(plans_d, "ut-fix-wave.review.json"), "w", encoding="utf-8") as handle:
            json.dump({"batch": "ut-fix-wave", "gates": {
                "momus": {"engine": "momus", "verdict": None, "note": os.path.join(evidence_d, "plan-v2(R1)—REJECT.md")},
                "plan_review": {"engine": "plan-review", "verdict": None, "note": os.path.join(evidence_d, "plan-v7(R7)—GO(有条件).md")},
            }}, handle)
        with open(os.path.join(evidence_d, "steps.json"), "w", encoding="utf-8") as handle:
            json.dump({"batch": "ut-fix-wave", "steps": [
                {"id": "plan", "status": "done", "who": "master", "verdict": "GO", "outputs": ["ut-fix-wave.md"]},
                {"id": "dual", "status": "stopped", "who": "master", "verdict": "未定谳", "outputs": []},
            ]}, handle)
        digest = json.loads(stage_digest(cwd_d, digest_home, at) or "{}")
        digest_steps = digest.get("steps") or {}
        digest_dual = digest_steps.get("dual") or []
        digest_review = digest_steps.get("review") or []
        checks.append(("digest-verdict-from-name", any(item.get("verdict") == "REJECT" for item in digest_dual)))
        checks.append(("digest-conditional-go", any(item.get("verdict") == "GO(有条件)" for item in digest_review)))
        digest_ledger = [item for item in digest_dual if item.get("src") == "ledger"]
        checks.append(("digest-master-is-lead", bool(digest_ledger) and all(item.get("who") == "主控" for item in digest_ledger)))
        checks.append(("digest-ledger-named", bool(digest_ledger) and all(item.get("name") for item in digest_ledger)))
        # plan 校验报告把判词写在「🟢 结论: …通过…」这种带 emoji 的行上，行首不是空白也要认。
        validate = os.path.join(evidence_d, "plan-validate-r6.txt")
        with open(validate, "w", encoding="utf-8") as handle:
            handle.write("🟢 结论: Plan 通过所有硬性检查，可以执行\n")
        checks.append(("digest-verdict-emoji-line", _verdict_of(validate) == "GO"))
        # 主控没写「主控台账」md，但会话 digest 里六步齐全；campaign 不能因此停在上一批。
        fake_collab = {"leads": [{
            "sessionId": "s-digest", "machine": "node-a",
            "lastActivityAt": iso_of_ms(at - 3600 * 1000),
            "digest": json.dumps({"batch": "r9f03-hook-activate", "kind": "heavy", "steps": {
                "plan": [{"name": "r9f03-hook-activate.md", "at": "12-11 07:55", "who": "主控", "verdict": None}],
                "dual": [{"name": "dual-fwd.md", "at": "12-11 08:00", "who": "doubao", "verdict": "REJECT", "st": "running"}],
            }}, ensure_ascii=False),
        }]}
        from_digest = digest_batches(fake_collab, at)
        checks.append(("campaign-from-digest", bool(from_digest)
                       and from_digest[0].get("batch") == "r9f03-hook-activate"
                       and from_digest[0].get("current") == "dual"))

        # steps.json 里还在跑的批也要进作战全景：台账没写「耗时」，跑了多久只有这里算得出来。
        steps_home = os.path.join(home, "steps")
        steps_repo = os.path.join(steps_home, "dev", "repo-a")
        steps_ev = os.path.join(steps_repo, ".omo", "evidence", "tr-selftest")
        os.makedirs(steps_ev)
        with open(os.path.join(steps_ev, "steps.json"), "w", encoding="utf-8") as handle:
            json.dump({"batch": "tr-selftest", "steps": [
                {"id": "plan", "status": "done", "who": "主控",
                 "started_at": iso_of_ms(at - 60 * 60 * 1000),
                 "finished_at": iso_of_ms(at - 50 * 60 * 1000)},
                {"id": "impl", "status": "running", "who": "doubao(cli pid 1)",
                 "started_at": iso_of_ms(at - 77 * 60 * 1000)},
            ]}, handle)
        steps_rows = steps_batches(steps_home, at)
        checks.append(("steps-batch-present", len(steps_rows) == 1
                       and steps_rows[0]["batch"] == "tr-selftest"))
        checks.append(("steps-batch-current", bool(steps_rows)
                       and steps_rows[0]["current"] == "implement"))
        impl_stage = next((s for s in (steps_rows[0]["stages"] if steps_rows else [])
                           if s["id"] == "implement"), None)
        plan_stage = next((s for s in (steps_rows[0]["stages"] if steps_rows else [])
                           if s["id"] == "plan"), None)
        checks.append(("steps-batch-spent-running", impl_stage is not None
                       and impl_stage["spentSec"] == 77 * 60))
        checks.append(("steps-batch-spent-done", plan_stage is not None
                       and plan_stage["spentSec"] == 10 * 60))
        # 台账里已经写了这批，就别再补一条同名的。
        ledger_home = os.path.join(home, "ledger")
        os.makedirs(os.path.join(ledger_home, "project", "report"), exist_ok=True)
        with open(os.path.join(ledger_home, "project", "report", "tr-selftest-主控台账-2026-12-11.md"), "w", encoding="utf-8") as handle:
            handle.write("# tr-selftest 主控台账\n\n## 派单\n\n| 时点 | 事 | 判定 |\n|---|---|---|\n| 12:00 | 实施 | 进行中 |\n")
        os.makedirs(ledger_home, exist_ok=True)
        merged = ledger_section(ledger_home, at)
        names = [item.get("batch") for item in merged.get("batches") or []]
        checks.append(("ledger-no-duplicate-steps-batch", names.count("tr-selftest") <= 1))

        # 41 sessions must be cut to 40 with a named truncation flag.
        many = {"omo": {"present": True, "sessions": [{"id": "x%d" % index} for index in range(41)]}}
        capped = build_report(dict(many), "selftest", [], at)
        checks.append(("session-cap", len(capped["engines"]["omo"]["sessions"]) <= MAX_SESSIONS))
        failed = [name for name, ok in checks if not ok]
        if failed:
            print("SELFTEST FAIL: " + ", ".join(failed))
            return 1
        print("SELFTEST OK n=%d" % len(checks))
        return 0
    finally:
        for root, dirs, files in os.walk(home, topdown=False):
            for name in files:
                try:
                    os.unlink(os.path.join(root, name))
                except OSError:
                    pass
            for name in dirs:
                try:
                    os.rmdir(os.path.join(root, name))
                except OSError:
                    pass
        try:
            os.rmdir(home)
        except OSError:
            pass


ARGS_RE = re.compile(r"^--(?P<key>[a-z-]+)=(?P<value>[A-Za-z0-9_.:+-]{0,64})$")


def parse_args(argv):
    parsed = {}
    for raw in argv:
        match = ARGS_RE.match(raw)
        if not match:
            raise SystemExit("probe: refused argument outside --key=value shape: %r" % raw[:40])
        parsed[match.group("key")] = match.group("value")
    return parsed


def main(argv):
    args = parse_args(argv)
    engine = args.get("engine", "all")
    if engine not in ("all", "omo", "opencode", "zcode"):
        raise SystemExit("probe: unknown --engine value")
    if engine == "all" and "--selftest" in argv:
        return selftest(argv)
    home = args.get("home") or os.path.expanduser("~")
    at_ms = int(args["now-ms"]) if "now-ms" in args else now_ms()
    machine = args.get("machine") or os.uname().nodename
    scan = scan_processes()
    engines = {}
    if engine in ("all", "omo"):
        engines["omo"] = omo_section(home, at_ms)
    if engine in ("all", "opencode"):
        engines["opencode"] = opencode_section(home, at_ms)
    if engine in ("all", "zcode"):
        engines["zcode"] = zcode_section(home, at_ms)
    collab = collab_section(home, at_ms)
    ledger = ledger_section(home, at_ms)
    report = build_report(engines, machine, scan, at_ms, collab=collab, ledger=ledger)
    sys.stdout.write(json.dumps(report, separators=(",", ":"), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    if "--selftest" in sys.argv[1:]:
        sys.exit(selftest(sys.argv[1:]))
    sys.exit(main(sys.argv[1:]))
