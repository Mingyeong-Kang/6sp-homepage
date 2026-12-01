"""
Ewha SafeMeal - 학교 식단 자동 수집 스크립트

하는 일
  1. 이화여대 홈페이지 식당 페이지(restaurant.do)에서 한 주 식단 HTML을 받는다
  2. 요일별 조식/중식/석식 메뉴를 뽑아 정리한다 ([한식]/[일품] 같은 코너도 구분)
  3. 결과를 data/weekly-menu.json 에 저장한다 (menu.js 의 MOCK_WEEKLY 와 같은 모양)
  4. 메뉴가 하나도 안 뽑히면(사이트 구조 변경 등) 저장하지 않고 실패 처리한다
  5. 메뉴 내용이 지난번과 같으면 파일을 다시 쓰지 않는다 (자동 실행 시 불필요한 PR 방지)

실행 방법
  python scripts/fetch_menu.py                         # 이번 주 신공학관(공대식당) → data/weekly-menu.json
  python scripts/fetch_menu.py --date 2026-11-16       # 그 날짜가 들어 있는 주
  python scripts/fetch_menu.py --cafeteria jinsunmi    # 다른 식당 → data/weekly-menu-jinsunmi.json
  python scripts/fetch_menu.py --stdout                # 저장하지 않고 화면에 출력만
  python scripts/fetch_menu.py --html 저장한페이지.html  # 인터넷 없이 저장된 HTML로 테스트

필요한 것: 파이썬 3.9 이상 (추가 설치 없음)
"""

import argparse
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # 저장소 최상위 폴더
DATA_DIR = BASE_DIR / "data"
KST = timezone(timedelta(hours=9))

PAGE_URL = "https://www.ewha.ac.kr/ewha/life/restaurant.do"

# id는 js/constants.js 의 SM.CAFETERIAS 와 맞춤. articleNo는 학교 홈페이지 식당 글 번호.
CAFETERIAS = {
    "engineering": {"name": "신공학관", "siteName": "공대식당", "articleNo": 905},
    "jinsunmi": {"name": "진선미관", "siteName": "진·선·미관 식당", "articleNo": 903},
    "ihouse": {"name": "I-House", "siteName": "I-House 학생식당", "articleNo": 339841},
    "hanuri": {"name": "한우리집", "siteName": "한우리집 식당", "articleNo": 899},
    "ehouse": {"name": "E-House", "siteName": "E-House 식당(201동)", "articleNo": 900},
}
DEFAULT_CAFETERIA = "engineering"  # 데모는 신공학관만 (교수님 조언)

MEAL_NAMES = {"breakfast": "조식", "lunch": "중식", "dinner": "석식"}
MEAL_ORDER = ["조식", "중식", "석식"]
WEEKDAYS = "월화수목금토일"


# ---------------------------------------------------------------
# 1. 페이지 받기
# ---------------------------------------------------------------
def build_url(article_no: int, week_date: "date | None") -> str:
    params = {"mode": "view", "articleNo": article_no, "article.offset": 0, "articleLimit": 10}
    if week_date:
        params["srDt"] = week_date.isoformat()  # 이 날짜가 들어 있는 주를 보여줌
    return f"{PAGE_URL}?{urllib.parse.urlencode(params)}"


def fetch_html(url: str, retries: int = 3) -> str:
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Ewha SafeMeal menu collector; student project)",
        "Accept-Language": "ko-KR,ko;q=0.9",
    })
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=20) as res:
                charset = res.headers.get_content_charset() or "utf-8"
                return res.read().decode(charset, errors="replace")
        except Exception as e:  # 네트워크 일시 오류는 잠깐 쉬고 다시
            last_err = e
            print(f"   ⚠️ {attempt}번째 요청 실패: {type(e).__name__}: {e}", file=sys.stderr)
            if attempt < retries:
                time.sleep(2 * attempt)
    raise SystemExit(f"❌ 식단 페이지를 받지 못했어요: {last_err}")


# ---------------------------------------------------------------
# 2. HTML에서 식단 부분만 뽑기
#    <div class="b-date-box"> ... <span>2026.11.30 ~ 2026.12.06</span>
#    <ul class="b-menu-box">
#      <li class="b-menu-day">
#        <div class="b-day">월 (11.30)</div>
#        <div class="b-menu lunch"><p class="m-title">- 중식 -</p><div><pre>[한식]\n샤브샤브국...</pre></div></div>
# ---------------------------------------------------------------
class MenuPageParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.week_text = ""
        self.days = []          # [{"label": "월 (11.30)", "meals": {"lunch": "원문"}}]
        self._stack = []        # 열린 태그마다 무슨 역할인지 기록
        self._in_date_box = 0
        self._capture = None    # 지금 글자를 모으는 곳: "week" / "day" / ("meal", 종류)

    def handle_starttag(self, tag, attrs):
        cls = (dict(attrs).get("class") or "").split()
        role = None
        if "b-date-box" in cls:
            role = "date-box"
            self._in_date_box += 1
        elif tag == "span" and self._in_date_box:
            role, self._capture = "week", "week"
        elif "b-menu-day" in cls:
            role = "day"
            self.days.append({"label": "", "meals": {}})
        elif "b-day" in cls and self.days:
            role, self._capture = "day-label", "day"
        elif "b-menu" in cls and self.days:
            kind = next((k for k in MEAL_NAMES if k in cls), None)
            role = ("meal", kind)
        elif tag == "pre":
            meal = next((r for r in reversed(self._stack) if isinstance(r, tuple)), None)
            if meal and meal[1]:
                role, self._capture = "pre", ("meal", meal[1])
                self.days[-1]["meals"].setdefault(meal[1], "")
        if tag not in ("br", "img", "input", "meta", "link", "hr"):
            self._stack.append(role)

    def handle_endtag(self, tag):
        if not self._stack:
            return
        role = self._stack.pop()
        if role == "date-box":
            self._in_date_box -= 1
        if role in ("week", "day-label", "pre"):
            self._capture = None

    def handle_startendtag(self, tag, attrs):
        if tag == "br" and isinstance(self._capture, tuple):
            self.handle_data("\n")

    def handle_data(self, data):
        if self._capture == "week":
            self.week_text += data
        elif self._capture == "day":
            self.days[-1]["label"] += data
        elif isinstance(self._capture, tuple):
            self.days[-1]["meals"][self._capture[1]] += data


def parse_week_range(text: str) -> "tuple[date, date]":
    found = re.findall(r"(\d{4})\.(\d{1,2})\.(\d{1,2})", text)
    if len(found) < 2:
        raise ValueError(f"주간 날짜를 읽지 못했어요: {text!r}")
    start, end = (date(int(y), int(m), int(d)) for y, m, d in found[:2])
    return start, end


def resolve_day_date(label: str, week_start: date) -> date:
    """'월 (11.30)' → 2026-11-30. 연도는 주 시작일 기준 (12월→1월 넘어가는 주 처리)."""
    m = re.search(r"\((\d{1,2})\.(\d{1,2})\)", label)
    if not m:
        raise ValueError(f"요일 날짜를 읽지 못했어요: {label!r}")
    month, day = int(m.group(1)), int(m.group(2))
    year = week_start.year + (1 if month < week_start.month else 0)
    return date(year, month, day)


CORNER_RE = re.compile(r"^\[(.+?)\]$")      # [한식], [일품]
NUMBER_RE = re.compile(r"^\d+\s*[.)]\s*")     # "1.도톰왕등심돈까스정식" → 번호 떼기


def parse_meal_text(raw: str) -> "tuple[list[str], list[dict]]":
    """<pre> 안의 글자 → (메뉴 목록, 코너별 목록). 코너 표시가 없으면 코너 목록은 비어 있음."""
    menus, corners = [], []
    for line in html.unescape(raw).splitlines():
        line = line.replace(" ", " ").strip()
        if not line or re.fullmatch(r"[-=*·\s]+", line):
            continue
        corner = CORNER_RE.match(line)
        if corner:
            corners.append({"name": corner.group(1).strip(), "menus": []})
            continue
        name = re.sub(r"\s+", " ", NUMBER_RE.sub("", line))
        if not name:
            continue
        menus.append(name)
        if corners:
            corners[-1]["menus"].append(name)
    corners = [c for c in corners if c["menus"]]
    return menus, corners


def parse_menu_page(page_html: str) -> dict:
    parser = MenuPageParser()
    parser.feed(page_html)
    parser.close()

    if not parser.week_text.strip():
        raise ValueError("식단 영역(b-date-box)을 찾지 못했어요. 학교 홈페이지 구조가 바뀌었을 수 있어요.")
    week_start, week_end = parse_week_range(parser.week_text)

    days = []
    for d in parser.days:
        day_date = resolve_day_date(d["label"], week_start)
        for kind, raw in d["meals"].items():
            menus, corners = parse_meal_text(raw)
            if not menus:  # 메뉴가 없는 끼니(주말, 휴무)는 넣지 않음 → 화면에서 '자료 없음'
                continue
            entry = {
                "date": day_date.isoformat(),
                "weekday": WEEKDAYS[day_date.weekday()],
                "meal": MEAL_NAMES[kind],
                "menus": menus,
            }
            if corners:
                entry["corners"] = corners
            days.append(entry)

    days.sort(key=lambda x: (x["date"], MEAL_ORDER.index(x["meal"])))
    return {"weekStart": week_start, "weekEnd": week_end, "days": days, "dayCount": len(parser.days)}


# ---------------------------------------------------------------
# 3. JSON 만들기 / 저장
# ---------------------------------------------------------------
def build_output(parsed: dict, cafeteria_id: str, source_url: str) -> dict:
    caf = CAFETERIAS[cafeteria_id]
    return {
        "week": f"{parsed['weekStart'].isoformat()} ~ {parsed['weekEnd'].isoformat()}",
        "cafeteria": caf["name"],
        "cafeteriaId": cafeteria_id,
        "source": source_url,
        "fetchedAt": datetime.now(KST).isoformat(timespec="seconds"),
        "days": parsed["days"],
    }


def same_content(path: Path, new: dict) -> bool:
    """fetchedAt만 다른 경우는 같은 내용으로 본다."""
    if not path.exists():
        return False
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return False
    strip = lambda d: {k: v for k, v in d.items() if k != "fetchedAt"}
    return strip(old) == strip(new)


def default_output_path(cafeteria_id: str) -> Path:
    if cafeteria_id == DEFAULT_CAFETERIA:
        return DATA_DIR / "weekly-menu.json"
    return DATA_DIR / f"weekly-menu-{cafeteria_id}.json"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="이화여대 학식 식단을 받아 JSON으로 저장합니다.")
    ap.add_argument("--cafeteria", default=DEFAULT_CAFETERIA, choices=sorted(CAFETERIAS),
                    help=f"식당 id (기본: {DEFAULT_CAFETERIA})")
    ap.add_argument("--date", type=date.fromisoformat,
                    help="이 날짜가 들어 있는 주를 받음 (YYYY-MM-DD, 기본: 이번 주)")
    ap.add_argument("--html", type=Path, help="인터넷 대신 저장된 HTML 파일을 읽음 (테스트용)")
    ap.add_argument("-o", "--output", type=Path, help="저장할 파일 경로")
    ap.add_argument("--stdout", action="store_true", help="저장하지 않고 화면에 출력")
    ap.add_argument("--allow-empty", action="store_true",
                    help="메뉴가 0개여도 저장 (방학 등 정말 식단이 없는 주)")
    args = ap.parse_args(argv)

    caf = CAFETERIAS[args.cafeteria]
    url = build_url(caf["articleNo"], args.date)

    if args.html:
        print(f"📄 {args.html} 읽는 중...", file=sys.stderr)
        page = args.html.read_text(encoding="utf-8")
    else:
        print(f"🌐 {caf['siteName']} 식단 받는 중... {url}", file=sys.stderr)
        page = fetch_html(url)

    try:
        parsed = parse_menu_page(page)
    except ValueError as e:
        print(f"❌ {e}", file=sys.stderr)
        return 1

    menu_count = sum(len(d["menus"]) for d in parsed["days"])
    print(f"   {parsed['weekStart']} ~ {parsed['weekEnd']}: 끼니 {len(parsed['days'])}개, 메뉴 {menu_count}개",
          file=sys.stderr)

    if parsed["dayCount"] == 0 or (menu_count == 0 and not args.allow_empty):
        print("❌ 메뉴를 하나도 찾지 못해서 저장하지 않았어요. "
              "(학교 페이지 구조가 바뀌었거나 아직 식단이 안 올라왔을 수 있어요. "
              "정말 식단이 없는 주라면 --allow-empty)", file=sys.stderr)
        return 1

    result = build_output(parsed, args.cafeteria, url)
    text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"

    if args.stdout:
        sys.stdout.write(text)
        return 0

    out = args.output or default_output_path(args.cafeteria)
    if same_content(out, result):
        print(f"✅ 지난번과 같은 식단이라 {out.name}을(를) 그대로 둡니다.", file=sys.stderr)
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"✅ 저장했어요: {out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
