/*
 * 식단 목록 화면 (Figma 03) + 자료 없음 화면 (Figma 04)
 * 담당: 이수빈
 * 사용: js/ui.js (UI), js/constants.js (SM)
 */
(function () {
  'use strict';

  // ---- Day.js 준비: 한국어로 바꾸고, 주(week) 계산 플러그인 끼우기 ----
  dayjs.locale('ko');
  dayjs.extend(window.dayjs_plugin_isoWeek);

  // ---- 화면의 빈 자리 (index.html에 만들어 둔 곳) ----
  const cafeteriaSlot = document.getElementById('menu-cafeteria'); // 식당 버튼 자리
  const titleSlot = document.getElementById('menu-title');         // 큰 날짜 제목 자리
  const weekSlot = document.getElementById('menu-week');           // "○월 ○일 주" 자리
  const datesSlot = document.getElementById('menu-dates');         // 날짜 띠 자리
  const bodySlot = document.getElementById('menu-body');           // 본문 자리

  // ---- 메모장: 지금 사용자가 무엇을 골랐는지 기억 ----
  const state = {
    cafeteria: 'engineering',  // 처음엔 신공학관 (진선미관은 준비 중)
    date: null,    // 기본 날짜는 메뉴 자료를 읽은 뒤 아래에서 지정
  };

  // 이번 주 메뉴 (data/weekly-menu.json, 민경님 수집 스크립트가 평일 아침 자동 갱신)
  // 처음엔 비어 있고, 맨 아래 [처음 한 번]에서 파일을 읽어 채움
  let weekly = { days: [] };

  // 알레르기 찾기 기계 (js/lookup.js의 createAllergenIndex로 만듦)
  // 메뉴 이름 → ① 영양사 성분표 → ② 식약처 레시피 → ③ 정보 없음 순서로 찾아 줌
  // 이것도 맨 아래 [처음 한 번]에서 자료 파일 3개를 읽은 뒤에 채움
  let allergenIndex = null;

  // 지금 화면에 그린 메뉴들: 메뉴 번호(data-menu-id) → 메뉴 이름
  // 메뉴 한 줄을 누르면 이 표에서 이름을 찾아 상세 시트를 엶 (renderMenus가 그릴 때마다 새로 채움)
  const shownMenus = new Map();

  // 설정 패널에서 저장한 알레르기 번호를 이름으로 변환
  function getMyAllergies() {
    try {
      const ids = JSON.parse(
        localStorage.getItem('safemeal.allergenIds')
      );

      if (!Array.isArray(ids)) return [];

      return SM.ALLERGENS
        .filter(function (allergen) {
          return ids.includes(allergen.id);
        })
        .map(function (allergen) {
          return allergen.name;
        });
    } catch (error) {
      return [];
    }
  }

  // ================= 날짜 계산 (Day.js) =================

  // [날짜 1] 처음 보여 줄 날짜
  // ① 오늘 (토요일·일요일이면 다음 월요일)
  // ② 그날 메뉴가 없으면 자료가 있는 날 중 가장 가까운 날
  // ③ 자료가 하나도 없으면 ①의 날짜 그대로
  function getDefaultDate() {
    let today = dayjs().startOf('day');
    if (today.day() === 6) today = today.add(2, 'day');
    if (today.day() === 0) today = today.add(1, 'day');
    const todayText = today.format('YYYY-MM-DD');

    const dates = getDataDates();
    if (dates.length === 0 || dates.includes(todayText)) return todayText;

    let nearest = dates[0];
    for (const d of dates) {
      const gap = Math.abs(dayjs(d).diff(today, 'day'));          // 오늘과 며칠 차이?
      const bestGap = Math.abs(dayjs(nearest).diff(today, 'day'));
      if (gap < bestGap) nearest = d;                             // 더 가까우면 바꾸기
    }
    return nearest;
  }

  // [날짜 2] 그 날짜에 메뉴가 있나? (메뉴판에서 같은 날짜를 찾아봄)
  function hasMenuOn(date) {
    return weekly.days.some((d) => d.date === date && d.menus.length > 0);
  }

  // [날짜 2-1] 메뉴가 있는 날짜들만 모아서 순서대로 (예: ['2026-11-16', …, '2026-11-19'])
  function getDataDates() {
    return weekly.days
      .filter((d) => d.menus.length > 0)
      .map((d) => d.date)
      .sort();
  }

  // [날짜 3] 고른 날짜가 들어 있는 주의 월요일
  function getMonday(date) {
    return dayjs(date).isoWeekday(1);
  }

  // [날짜 4] 날짜 띠에 넣을 월~금 5칸 만들기
  function buildWeekDays(date) {
    const monday = getMonday(date);
    const days = [];
    for (let i = 0; i < 5; i++) {
      const d = monday.add(i, 'day');
      days.push({
        date: d.format('YYYY-MM-DD'), // "2026-11-16"
        dow: d.format('dd'),          // "월"
        day: d.date(),                // 16
        hasData: hasMenuOn(d.format('YYYY-MM-DD')),
      });
    }
    return days;
  }

  // [날짜 5] 보고 있는 주가 이번 주보다 이전인가?
  // 월요일에 새 주 식단이 아직 반영되지 않았으면, 기본 날짜가 "가장 가까운 자료 날짜"인 지난주로 잡힘
  // 날짜 글자("2026-12-02")는 같은 모양이라 크기 비교(<)로 앞뒤를 알 수 있음
  function isPastWeek(date) {
    const thisMonday = getMonday(dayjs().startOf('day')).format('YYYY-MM-DD');
    return getMonday(date).format('YYYY-MM-DD') < thisMonday;
  }

  // ================= 메뉴 한 줄 만들기 =================

  // [바꾸기 표] 비교 기계의 판정(level) → 화면 스티커 이름(status)
  const LEVEL_TO_STATUS = {
    danger: 'contains', // 🔴 포함
    caution: 'may',     // 🟠 포함 가능
    unknown: 'unknown', // ⚪ 정보 부족
    ok: 'clear',        // 🟢 확인된 충돌 없음
  };

  // [메뉴 1] 알레르기 목록 → "⑤⑥⑮" 같은 동그라미 숫자 글자
  function circledList(list) {
    return list.map((a) => SM.circled(a.no)).join('');
  }

  // [메뉴 2] 메뉴 이름 아래 작은 설명줄 만들기
  // 예: "확정 ⑤⑥⑩ · 영양사 제공 (학식 기준)", "추정 ⑤⑥ · 가능 ⑮ · 표준 레시피 기준 추정"
  function buildDesc(result) {
    // "확정"은 영양사 자료일 때만 (나눠서 찾은 메뉴는 모든 조각이 영양사 자료일 때만 high)
    const fromDietitian =
      result.source === 'dietitian' ||
      (result.source === 'combined' && result.confidence === 'high');

    const parts = [];
    if (result.allergens.length > 0) {
      parts.push((fromDietitian ? '확정 ' : '추정 ') + circledList(result.allergens));
    }
    if (result.possibleFromName.length > 0) {
      parts.push('가능 ' + circledList(result.possibleFromName));
    }
    if (result.status === 'none_estimated') {
      parts.push('주요 19종 추정 불가');
    }
    // 출처는 항상 넣기 (안전 규칙 2번)
    parts.push(shortSourceLabel(result));
    if (result.note) {
      parts.push('참고: ' + result.note); // 영양사 참고 사항 (예: "육수 확인") - 안전에 중요
    }
    return parts.join(' · ');
  }

  // 출처 문구 줄이기: 레시피 "2개 이상" 묶음일 때만 괄호 속 이름 목록을 뺌
  //   "표준 레시피 5개 기준 추정 (떡볶이, …)" → "표준 레시피 5개 기준 추정"
  // 아래는 괄호를 그대로 둠 (다른 요리로 추정했다는 표시라서 지우면 안 됨)
  //   "표준 레시피 기준 추정 ('유린기')"           ← 돈까스유린기를 '유린기'로 추정
  //   "표준 레시피 1개 기준 추정 (미니밥버거)"      ← 미니밥을 '미니밥버거'로 추정
  //   "영양사 제공 (학식 기준)"
  function shortSourceLabel(result) {
    const label = result.sourceLabel;
    const count = label.match(/레시피 (\d+)개/);
    if (result.source === 'recipe' && count && Number(count[1]) >= 2) {
      return label.replace(/\s*\(.*\)$/, '');
    }
    return label;
  }

  // [메뉴 3] 메뉴 이름 하나 → UI.menuItem이 원하는 모양으로 바꾸기
  function toMenuItem(menuName, index) {
    const result = allergenIndex.find(menuName);           // 찾기 기계 (lookup.js)
    const myAllergies = getMyAllergies();
    const check = checkMenu(result, myAllergies);          // 비교 기계 (lookup.js)
    const id = state.date + '-' + index;
    shownMenus.set(id, menuName);                          // 누르면 이름을 찾을 수 있게 기록

    return {
      id: id,
      name: menuName,
      desc: buildDesc(result),
      status: LEVEL_TO_STATUS[check.level],
      statusDetail: check.hits.map(function (allergen) {
        return allergen.name;
      }).join(', ')
    };
  }

  // ================= 화면 그리기 =================

  // [그리기 1] 식당 선택 버튼 (진선미관 / 신공학관)
  function renderCafeteria() {
    cafeteriaSlot.innerHTML = UI.segmented({
      name: 'cafeteria',
      label: '식당 선택',
      value: state.cafeteria,
      options: SM.CAFETERIAS.map((c) => ({ value: c.id, label: c.name })),
    });
  }

  // [그리기 2] 큰 날짜 제목 + "○월 ○일 주" + 날짜 띠
  function renderDates() {
    titleSlot.textContent = dayjs(state.date).format('M월 D일 (dd)');          // "11월 20일 (금)"
    weekSlot.textContent = getMonday(state.date).format('YYYY년 M월 D일 주');  // "2026년 11월 16일 주"
    datesSlot.innerHTML = UI.dateStrip({
      days: buildWeekDays(state.date),
      selected: state.date,
      // 학교 식단도 이번 주만 공개해서 다른 주로 이동하지 않음 → 이전·다음 주 화살표를 아예 그리지 않음
      showNav: false,
    });
  }

  // [그리기 3] 메뉴 영역: 범례 + 끼니 카드 (Figma 03)
  function renderUnconfiguredMenu(menuName, index) {
    const result = allergenIndex.find(menuName);
    const allergenNumbers = new Set(
      result.allergens.concat(result.possibleFromName).map(function (allergen) {
        return allergen.no;
      })
    );

    const informationMissing =
      result.status === 'needs_check' ||
      result.status === 'none_estimated';

    const badgeText = informationMissing || allergenNumbers.size === 0
      ? '정보 부족'
      : '성분 ' + allergenNumbers.size + '종';

    const id = state.date + '-' + index;
    shownMenus.set(id, menuName);                          // 누르면 이름을 찾을 수 있게 기록

    return `
      <button
        type="button"
        class="menu-item"
        data-menu-id="${UI.esc(id)}"
      >
        <span class="menu-item__text">
          <span class="menu-item__name">${UI.esc(menuName)}</span>
          <span class="menu-item__desc">
            ${UI.esc(buildDesc(result))}
          </span>
        </span>
        <span class="settings-ingredient-badge">
          ${UI.esc(badgeText)}
        </span>
        ${UI.icon('chevron-right', 16, 'menu-item__chevron')}
      </button>
    `;
  }
  // [코너 1] 하루 메뉴를 코너(한식·일품)별로 나누기
  // 학교 페이지에 [한식]/[일품] 표시가 있을 때만 corners가 옴 → 없으면 전체 메뉴를 코너 하나로
  function getCorners(day) {
    if (Array.isArray(day.corners) && day.corners.length > 0) {
      return day.corners;
    }
    return [{ name: '', menus: day.menus }];
  }

  // [코너 2] 카드 제목: "중식 · 한식" (Figma 03). 코너 이름이 없으면 "중식"
  function cornerTitle(day, corner) {
    return corner.name ? day.meal + ' · ' + corner.name : day.meal;
  }

  // [코너 3] 일품 카드 위 안내 (Figma 03: 일품 카드 제목 아래 안내 문구)
  // UI.mealCard에는 카드 안 문구 옵션이 없어서 카드 바로 위(밖)에 표시
  function cornerNote(corner) {
    if (corner.name !== '일품') return '';
    return `<p class="menu-corner__note">${UI.icon('info', 14)}<span>일품은 메뉴가 자주 바뀌어 성분 자료가 없는 경우가 많아요. 드시기 전에 식당에 꼭 확인하세요.</span></p>`;
  }

  function renderMenus() {
    const day = weekly.days.find(function (day) {
      return day.date === state.date;
    });
    const corners = getCorners(day);
    shownMenus.clear(); // 날짜가 바뀌면 이전 날짜 메뉴 기록은 지우고 새로 채움

    // 메뉴 번호는 "코너번호-줄번호" (예: 1-0) → 코너가 달라도 data-menu-id가 겹치지 않게
    if (getMyAllergies().length === 0) {
      const cards = corners.map(function (corner, ci) {
        const title = cornerTitle(day, corner);
        return `
          <div class="menu-corner">
            ${cornerNote(corner)}
            <section class="meal-card" aria-label="${UI.esc(title)}">
              <div class="meal-card__head">
                <h2 class="meal-card__title">${UI.esc(title)}</h2>
              </div>

              ${ci === 0 ? `
              <p class="settings-menu-guide">
                설정 전에는 성분 번호를 보여드려요.
                내 알레르기를 설정하면 메뉴별 일치 여부를 확인할 수 있어요.
              </p>` : ''}

              <div class="meal-card__list">
                ${corner.menus.map((name, i) => renderUnconfiguredMenu(name, ci + '-' + i)).join('')}
              </div>
            </section>
          </div>`;
      }).join('');

      return `<div class="menu-meals">${cards}</div>`;
    }

    const cards = corners.map(function (corner, ci) {
      const items = corner.menus.map((name, i) => toMenuItem(name, ci + '-' + i));
      return `
        <div class="menu-corner">
          ${cornerNote(corner)}
          ${UI.mealCard({ title: cornerTitle(day, corner), items: items })}
        </div>`;
    }).join('');

    return `
      <div class="menu-legend">${UI.statusLegend()}</div>
      <div class="menu-meals">${cards}</div>
    `;
  }
  // [빈 상태 틀] 점선 박스 (Figma 04). 공통 컴포넌트에 없어서 직접 만듦
  // textHtml은 내가 만든 문장만 넣기 (메뉴 이름 같은 외부 글자는 UI.esc 거쳐서)
  function emptyState({ icon, title, textHtml, actions, hint }) {
    return `
      <section class="menu-empty">
        <div class="menu-empty__icon">${UI.icon(icon, 30)}</div>
        <h2 class="menu-empty__title">${UI.esc(title)}</h2>
        <p class="menu-empty__text">${textHtml}</p>
        <div class="menu-empty__actions">${actions}</div>
      </section>
      <p class="menu-empty__hint">${UI.esc(hint)}</p>`;
  }

  // [그리기 4] 메뉴 없는 날 (Figma 04)
  function renderNoData() {
    const dates = getDataDates();

    // 자료 날짜가 하나도 없으면 "마지막 자료" 안내를 할 수 없음
    // (dayjs(undefined)는 오늘 날짜가 돼서 "마지막 자료는 오늘"이라는 틀린 안내가 나오기 때문)
    if (dates.length === 0) {
      return emptyState({
        icon: 'calendar',
        title: '아직 받은 식단 자료가 없습니다',
        textHtml: 'SafeMeal은 학교 홈페이지에 식단이 올라온 날짜만 보여드려요. 식단이 올라오면 날짜별 메뉴를 보여드릴게요.',
        actions: UI.button({ label: '메뉴 이름으로 찾기', icon: 'search', href: 'search.html' }),
        hint: '날짜 아래 점(•)이 있는 날만 자료가 있습니다.',
      });
    }

    const last = dates[dates.length - 1];  // 가장 마지막 자료 날짜
    const lastText = dayjs(last).format('M월 D일 (dd)');
    return emptyState({
      icon: 'calendar-x',
      title: '이 날짜는 자료를 확보하지 못했습니다',
      textHtml: `SafeMeal은 학교 홈페이지에 식단이 올라온 날짜만 보여드려요. 신공학관의 마지막 자료는 <b>${UI.esc(lastText)}</b>입니다.`,
      actions:
        UI.button({ label: dayjs(last).format('M월 D일') + ' 식단 보기', variant: 'primary', icon: 'calendar', attrs: { 'data-goto-date': last } }) +
        UI.button({ label: '메뉴 이름으로 찾기', icon: 'search', href: 'search.html' }),
      hint: '날짜 아래 점(•)이 있는 날만 자료가 있습니다. 신공학관 자료 기간: ' +
        dayjs(dates[0]).format('YYYY년 M월 D일') + ' ~ ' + dayjs(last).format('M월 D일'),
    });
  }

  // [그리기 5] 진선미관 준비 중 (04와 같은 틀, 문구만 다름)
  function renderPreparing() {
    return emptyState({
      icon: 'construction',
      title: '진선미관 자료는 준비 중입니다',
      textHtml: '지금은 신공학관 식단만 제공해요. 진선미관은 영양사님 자료를 받으면 추가할 예정이에요.',
      actions:
        UI.button({ label: '신공학관 식단 보기', variant: 'primary', icon: 'calendar', attrs: { 'data-goto-cafeteria': 'engineering' } }) +
        UI.button({ label: '메뉴 이름으로 찾기', icon: 'search', href: 'search.html' }),
      hint: '진선미관 메뉴는 메뉴 검색에서도 아직 나오지 않을 수 있어요.',
    });
  }

  // [그리기 5-1] 자료 파일을 불러오지 못했을 때 (04와 같은 틀 + 다시 시도 버튼)
  function renderLoadError() {
    return emptyState({
      icon: 'cloud-off',
      title: '식단 자료를 불러오지 못했습니다',
      textHtml: '이번 주 메뉴와 알레르기 자료를 받는 중에 문제가 생겼어요. 인터넷 연결을 확인하고 다시 시도해 주세요.',
      actions:
        UI.button({ label: '다시 시도', variant: 'primary', icon: 'refresh-cw', attrs: { 'data-retry': true } }) +
        UI.button({ label: '메뉴 이름으로 찾기', icon: 'search', href: 'search.html' }),
      hint: '계속 안 되면 잠시 후 다시 열어 주세요. 알레르기가 있으면 식당에 꼭 확인하세요.',
    });
  }

  // [그리기 5-3] 지난주 식단 안내 (예: 월요일 아침, 새 주 식단이 아직 반영되기 전)
  function renderPastWeekNotice() {
    const week = getMonday(state.date).format('M월 D일');
    return `
      <div class="menu-past-week">
        ${UI.callout({
          variant: 'info',
          title: '지난주 식단이에요',
          text: '이번 주 식단이 아직 반영되지 않아 가장 최근 식단(' + week + ' 주)을 보여드려요. 새 식단이 반영되면 이번 주로 바뀌어요.',
        })}
      </div>`;
  }

  // [그리기 5-2] 자료를 받는 동안 보여 줄 스켈레톤 (범례 + 끼니 카드 뼈대, 모양은 menu.css)
  // 회색 상자는 화면 읽기 프로그램에 의미가 없어서 숨기고(aria-hidden), 대신 sr-only 글자로 알려 줌
  function renderLoading() {
    const row = `
      <div class="menu-skeleton__row">
        <div class="menu-skeleton__text">
          <span class="menu-skeleton__bar menu-skeleton__bar--name"></span>
          <span class="menu-skeleton__bar menu-skeleton__bar--desc"></span>
        </div>
        <span class="menu-skeleton__bar menu-skeleton__bar--badge"></span>
      </div>`;
    const legendPill = '<span class="menu-skeleton__bar menu-skeleton__bar--pill"></span>';

    return `
      <div class="menu-skeleton" role="status">
        <span class="sr-only">식단 자료를 불러오는 중이에요</span>
        <div class="menu-skeleton__legend" aria-hidden="true">${legendPill.repeat(4)}</div>
        <div class="menu-skeleton__card" aria-hidden="true">
          <span class="menu-skeleton__bar menu-skeleton__bar--title"></span>
          ${row.repeat(5)}
        </div>
      </div>`;
  }

  // [그리기 6] 본문: 상황에 따라 세 갈래 중 하나
  function renderBody() {
    const notice = document.getElementById('allergy-settings-notice');

    notice.innerHTML = getMyAllergies().length
      ? ''
      : UI.callout({
          variant: 'brand',
          title: '내 알레르기를 설정하면 메뉴마다 포함 여부를 알려드려요',
          text:
            '식약처 표시 대상 19종 중에서 고르면 됩니다. ' +
            '로그인 없이 이 기기 브라우저에만 저장됩니다.',
          action: UI.button({
            label: '알레르기 설정하기',
            variant: 'primary',
            icon: 'sliders',
            attrs: { 'data-open-settings': true }
          })
        });

    if (state.cafeteria !== 'engineering') {
      bodySlot.innerHTML = renderPreparing();
      return;
    }

    // 지난주 식단을 보고 있으면 맨 위에 안내 (새 주 식단이 아직 반영되지 않은 경우)
    const pastWeek = isPastWeek(state.date) ? renderPastWeekNotice() : '';
    bodySlot.innerHTML = pastWeek + (hasMenuOn(state.date) ? renderMenus() : renderNoData());
  }

  // [신호 받기 1] 식당 버튼을 누르면 → 메모장 고치기 → 본문 다시 그리기
  cafeteriaSlot.addEventListener('sm:segment', (e) => {
    if (e.detail.name !== 'cafeteria') return; // 다른 세그먼트 신호면 무시
    state.cafeteria = e.detail.value;
    renderBody();
  });

  // [신호 받기 2] 날짜 칸을 누르면 → 메모장 고치기 → 날짜·본문 다시 그리기
  datesSlot.addEventListener('sm:date', (e) => {
    state.date = e.detail.date;
    renderDates();
    renderBody();
  });

  // [신호 받기 3] 본문 안 버튼 누르기 (메뉴 한 줄, 빈 상태 박스 버튼)
  bodySlot.addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-menu-id]');              // 메뉴 한 줄 → 상세 시트 (장은서 detail.js)
    if (menuBtn) {
      const name = shownMenus.get(menuBtn.dataset.menuId);
      const day = weekly.days.find((d) => d.date === state.date);
      if (name) {
        // 누른 날짜·끼니를 같이 넘기면 시트 위쪽에 "12/4(금) 중식"처럼 먼저 보여 줌
        openMenuDetail(name, { date: state.date, meal: day ? day.meal : '' });
      }
      return;
    }

    const gotoDate = e.target.closest('[data-goto-date]');           // "○월 ○일 식단 보기"
    if (gotoDate) {
      state.date = gotoDate.dataset.gotoDate;
      renderDates();
      renderBody();
      return;
    }
    const gotoCafe = e.target.closest('[data-goto-cafeteria]');      // "신공학관 식단 보기"
    if (gotoCafe) {
      state.cafeteria = gotoCafe.dataset.gotoCafeteria;
      renderCafeteria(); // 위쪽 식당 버튼 색도 바꿔야 하니까 다시 그리기
      renderBody();
      return;
    }
    const retry = e.target.closest('[data-retry]');                  // 불러오기 실패 → "다시 시도"
    if (retry) {
      start();
    }
  });

  document.addEventListener('sm:allergens-changed', function () {
    if (!allergenIndex) return; // 아직 자료를 읽는 중이면 다 읽은 뒤 start()가 그려 줌
    renderBody();
  });
  // [처음 한 번] 자료 파일 4개 읽기 → 찾기 기계 만들기 → 기본 날짜 정하기 → 화면 그리기
  // 함수로 만들어 두면 나중에 "다시 시도" 버튼에서 start()만 다시 부르면 됨
  async function start() {
    bodySlot.innerHTML = renderLoading(); // 받는 동안 안내 (다시 시도를 눌렀을 때도 바로 반응이 보이게)
    try {
      // 파일 4개를 한 번에 요청하고, 4개가 모두 도착할 때까지 기다림
      // (fetch 경로는 menu.js 위치가 아니라 index.html 위치 기준)
      const [weeklyData, dietitian, recipes, rules] = await Promise.all([
        getJson('data/weekly-menu.json'),          // 이번 주 메뉴
        getJson('data/dietitian-allergens.json'),  // 영양사 성분표
        getJson('data/recipe-allergens.min.json'), // 식약처 레시피 (화면용 작은 파일)
        getJson('data/allergen_rules.json'),       // 메뉴 이름 → 알레르기 규칙
      ]);

      weekly = weeklyData;                                           // 빈 메뉴판에 진짜 메뉴 넣기
      allergenIndex = createAllergenIndex(dietitian, recipes, rules); // 찾기 기계 완성

      state.date = getDefaultDate(); // 메뉴가 있어야 기본 날짜를 고를 수 있음
      renderCafeteria();
      renderDates();
      renderBody();
    } catch (error) {
      console.error('식단 자료를 불러오지 못했어요:', error); // 개발자용: 어떤 파일이 왜 실패했는지
      bodySlot.innerHTML = renderLoadError();                // 사용자용: 04 빈 상태 + 다시 시도
    }
  }

  // 파일 하나 받아서 JSON으로 바꾸기 (404 같은 서버 오류도 실패로 처리)
  async function getJson(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(url + ' (' + r.status + ')');
    return r.json();
  }

  start();


})();
