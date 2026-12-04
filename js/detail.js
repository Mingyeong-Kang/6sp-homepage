/*
 * 메뉴 상세 시트 (Figma 05, 10) - 검색 화면과 식단 화면이 함께 쓰는 공통 파일
 * 담당: 장은서
 * 필요: js/icons.js, js/constants.js, js/ui.js, js/lookup.js 를 먼저 불러오고, css/detail.css 를 연결
 *
 * 사용
 *   openMenuDetail('배추김치');                          // 메뉴 이름으로 열기
 *   openMenuDetail('배추김치', { date: '2026-12-03', meal: '중식' });  // 누른 날짜·끼니를 앞에 표시
 */
(function () {
  'use strict';

  // checkMenu()의 판정(danger/caution/unknown/ok) → 화면 배지 상태(contains/may/unknown/clear)
  const LEVEL_TO_STATUS = { danger: 'contains', caution: 'may', unknown: 'unknown', ok: 'clear' };

  let dataDate = ''; // 영양사 자료 JSON이 만들어진 날 (YYYY-MM-DD)
  let weeklyDate = ''; // 이번 주 식단을 학교 홈페이지에서 수집한 날 (YYYY-MM-DD)
  let loading = null;
  let opening = false;

  /* ---------------- 날짜·끼니 ---------------- */

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

  // 날짜는 두 형식: 이번 주 식단 "2026-11-30", 영양사 자료 "10/26"(연도 없음 → 자료가 만들어진 해로 봄)
  function dateParts(date) {
    if (ISO_DATE.test(date)) return date.split('-').map(Number);
    const [month, day] = date.split('/').map(Number);
    return [Number(dataDate.slice(0, 4)) || new Date().getFullYear(), month, day];
  }

  function formatDate(date) {
    const [year, month, day] = dateParts(date);
    const weekday = '일월화수목금토'[new Date(year, month - 1, day).getDay()];
    return `${month}/${day}(${weekday})`;
  }

  function isSameDay(a, b) {
    return dateParts(a).join('-') === dateParts(b).join('-');
  }

  // 메뉴가 나온 날 목록: [{ date, meal, category }]
  function servingsOf(entry) {
    if (entry.servings) return entry.servings;
    return (entry.dates || []).map((date) => ({ date: date, meal: entry.category, category: entry.category }));
  }

  function formatServing(serving) {
    return [formatDate(serving.date), serving.category].filter(Boolean).join(' ');
  }

  // "11/30(월), 12/1(화) 중식 한식 · 10/26(월) 중식" 처럼 끼니가 같은 날끼리 묶음
  function servedText(servings) {
    if (!servings.length) return '날짜 정보 없음';
    const groups = new Map();
    servings.forEach((s) => {
      if (!groups.has(s.category)) groups.set(s.category, []);
      groups.get(s.category).push(formatDate(s.date));
    });
    return Array.from(groups, ([category, dates]) => `${dates.join(', ')} ${category}`.trim()).join(' · ');
  }

  function getMyAllergies() {
    try {
      const ids = JSON.parse(localStorage.getItem('safemeal.allergenIds'));
      return Array.isArray(ids) ? ids : [];
    } catch (error) {
      return [];
    }
  }

  // "확정"은 영양사 자료일 때만 (lookup.js의 confidence가 high). 레시피·이름으로 짐작한 것은 "추정"
  function certainty(result) {
    return result.confidence === 'high' ? '확정' : '추정';
  }

  /* ---------------- 자료 불러오기 ---------------- */

  // 이번 주 메뉴(weekly-menu.json)를 영양사 성분표 메뉴와 합침. 이번 주 메뉴가 앞에 옴
  // 같은 이름(표기 차이 무시)은 하나로 합치고 날짜만 더함
  function mergeWeekly(baseMenus, weekly) {
    if (!weekly || !Array.isArray(weekly.days)) return baseMenus;
    const thisWeek = new Map();
    weekly.days.forEach((day) => {
      if (!ISO_DATE.test(day.date)) throw new Error(`weekly-menu.json 날짜 형식 오류: ${day.date}`);
      const corners = day.corners && day.corners.length ? day.corners : [{ name: '', menus: day.menus }];
      corners.forEach((corner) => {
        (corner.menus || []).forEach((name) => {
          const key = normalizeMenuName(name);
          const category = [day.meal, corner.name].filter(Boolean).join(' ');
          if (!thisWeek.has(key)) thisWeek.set(key, { name: name, category: category, servings: [] });
          const { servings } = thisWeek.get(key);
          // 같은 날이라도 중식·석식은 따로 보관
          if (!servings.some((s) => s.date === day.date && s.category === category)) {
            servings.push({ date: day.date, meal: day.meal || '', category: category });
          }
        });
      });
    });

    const baseByKey = new Map(baseMenus.map((m) => [normalizeMenuName(m.name), m]));
    const weekMenus = Array.from(thisWeek, ([key, menu]) => {
      const old = baseByKey.get(key);
      if (!old) return { ...menu, weekly: true };
      const oldServings = servingsOf(old).filter((o) => !menu.servings.some((s) => isSameDay(o.date, s.date)));
      return { ...old, category: menu.category, servings: [...menu.servings, ...oldServings], weekly: true };
    });
    return [...weekMenus, ...baseMenus.filter((m) => !thisWeek.has(normalizeMenuName(m.name)))];
  }

  // 이번 주 식단은 선택 자료: 내용이 이상해서 합치다 실패해도 영양사 자료는 그대로 씀
  function safeMergeWeekly(baseMenus, weekly) {
    try {
      return mergeWeekly(baseMenus, weekly);
    } catch (error) {
      console.error('weekly-menu.json을 합치지 못했어요', error);
      return baseMenus;
    }
  }

  // 404 같은 서버 오류도 실패로 처리 (r.ok 확인 없이 json()을 부르면 오류 원인이 가려짐)
  const getJson = (url) => fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${url} (${r.status})`);
    return r.json();
  });

  // 자료는 한 번만 불러와서 함께 씀. 실패하면 다음에 다시 시도
  function load() {
    if (loading) return loading;
    loading = Promise.all([
      getJson('data/dietitian-allergens.json'),
      getJson('data/recipe-allergens.min.json'),
      getJson('data/allergen_rules.json'),
      getJson('data/weekly-menu.json').catch(() => null), // 이번 주 메뉴가 없어도 동작
    ]).then(([dietitian, recipes, rules, weekly]) => {
      dataDate = String(dietitian.generated_at || '').slice(0, 10);
      weeklyDate = String((weekly && weekly.fetchedAt) || '').slice(0, 10);
      return {
        index: createAllergenIndex(dietitian, recipes, rules),
        menus: safeMergeWeekly(dietitian.menus, weekly),
      };
    }).catch((error) => {
      loading = null;
      throw error;
    });
    return loading;
  }

  /* ---------------- 상세 시트 ---------------- */

  // 내 알레르기 하나에 대한 판정 이유 문구 (checkMenu의 level/reason 기준)
  function judgeDesc(check, result) {
    if (check.level === 'danger') return `${certainty(result)} 성분 목록에 있음`;
    if (check.level === 'caution') return '포함 가능 목록에 있음';
    if (check.level === 'unknown') {
      if (check.reason === 'low_confidence') return '비슷한 레시피로 추정한 결과라 확정할 수 없음';
      if (check.reason === 'none_estimated') return '자료에 표시된 성분이 없어 확인 필요';
      return '자료가 부족해 판정할 수 없음';
    }
    return '확인된 성분 목록에는 없음';
  }

  // 내가 고른 알레르기를 전부 나열해서 각각 판정 (걸린 것만 보여주면 나머지가 "문제없음"처럼 보임)
  function buildJudgeSection(result) {
    const mine = SM.ALLERGENS.filter((a) => getMyAllergies().includes(a.id));
    const body = mine.length
      ? mine.map((a) => {
          const check = checkMenu(result, [a.id]);
          return UI.judgeRow({ allergenId: a.id, desc: judgeDesc(check, result), status: LEVEL_TO_STATUS[check.level] });
        }).join('')
      : '<p class="menu-detail__empty">내 알레르기를 설정하면 이 메뉴와 비교해 드려요.</p>';
    return `<section><h3 class="menu-detail__heading">내 알레르기 판정</h3>${body}</section>`;
  }

  // 맨 위 경고 박스: 내 알레르기가 걸리거나 정보가 부족할 때만 (충돌 없음은 박스를 띄우지 않음 → 안전 표시 금지)
  function buildAlert(result) {
    if (!getMyAllergies().length) return '';
    const check = checkMenu(result, getMyAllergies());
    const names = check.hits.map((h) => h.name).join(', ');
    if (check.level === 'danger') {
      return UI.callout({
        variant: 'danger',
        title: certainty(result) === '확정' ? `${names} 성분이 들어 있어요` : `${names} 성분이 들어 있는 것으로 추정돼요`,
        text: `${certainty(result)} 성분에 내 알레르기가 있어요. (출처: ${result.sourceLabel})`,
      });
    }
    if (check.level === 'caution') {
      return UI.callout({
        variant: 'warn',
        title: `${names} 성분이 들어 있을 수 있어요`,
        text: `재료를 확정하지 못해 '포함 가능'으로 표시합니다. 정확한 재료는 식당에 확인하세요. (출처: ${result.sourceLabel})`,
      });
    }
    if (check.level === 'unknown') {
      return UI.callout({
        variant: 'warn',
        title: '판정에 필요한 정보가 부족해요',
        text: '안전하다는 뜻이 아니에요. 드시기 전 식당에 꼭 확인하세요.',
      });
    }
    return '';
  }

  // 성분 태그: 내 알레르기와 겹치면 "· 내 알레르기" 표시와 강조 색
  function buildIngredientSection(result) {
    const mine = getMyAllergies();
    const rows = [];
    if (result.allergens.length) {
      const tags = result.allergens.map((a) => UI.allergenTag(a.no, 'confirmed', { mine: mine.includes(a.no) })).join('');
      rows.push(UI.tagRow(certainty(result), tags));
    }
    if (result.possibleFromName.length) {
      const tags = result.possibleFromName
        .map((a) => (mine.includes(a.no) ? UI.allergenTag(a.no, 'may', { mine: true }) : UI.allergenTag(a.no, 'may-other')))
        .join('');
      rows.push(UI.tagRow('포함 가능', tags));
    }
    if (!rows.length) {
      rows.push('<p class="menu-detail__empty">표시된 성분이 없어요. 안전하다는 뜻은 아니에요.</p>');
    }
    return `<section><h3 class="menu-detail__heading">성분</h3>${rows.join('')}</section>`;
  }

  // 상세 시트 본문: 경고, 내 알레르기 판정, 성분, 출처·날짜
  function buildBody(entry, result) {
    const rows = [buildAlert(result), buildJudgeSection(result), buildIngredientSection(result)];
    rows.push(UI.infoRow('출처', result.sourceLabel));
    rows.push(UI.infoRow('제공된 날', servedText(servingsOf(entry))));
    if (entry.weekly && weeklyDate) rows.push(UI.infoRow('식단 수집일', weeklyDate));
    // 영양사 자료의 날짜와 "영양사 참고"는 영양사 자료로 판정한 메뉴에만 (추정 메뉴에 붙이면 영양사가 확인한 것처럼 보임)
    if (result.confidence === 'high' && dataDate) rows.push(UI.infoRow('자료 정리일', dataDate));
    if (result.note) rows.push(UI.infoRow(result.source === 'dietitian' ? '영양사 참고' : '참고', result.note));
    return rows.filter(Boolean).join('');
  }

  // 위쪽 칩: 식당, 제공된 날짜와 끼니
  function buildMeta(entry) {
    const first = servingsOf(entry)[0];
    return ['신공학관', first ? formatServing(first) : entry.category].filter(Boolean);
  }

  // 이미 찾아 둔 메뉴(entry)와 판정 자료(result)로 시트 열기
  function show(entry, result) {
    return UI.openSheet({
      meta: buildMeta(entry),
      title: entry.name,
      body: buildBody(entry, result),
      actions: UI.button({ label: '닫기', variant: 'primary', attrs: { 'data-sheet-close': true } }),
      footnote: '‘확인된 충돌 없음’을 포함해 어떤 표시도 알레르기 안전을 보장하지 않습니다. 심한 알레르기가 있다면 드시기 전 식당에 확인하세요.',
    });
  }

  // 누른 날짜·끼니를 맨 앞에 두어 위쪽 칩에 보이게 함
  function withClicked(entry, date, meal) {
    if (!date) return entry;
    const servings = servingsOf(entry);
    const isClicked = (s) => isSameDay(s.date, date) && (!meal || s.meal === meal);
    const clicked = servings.filter(isClicked);
    const first = clicked.length ? clicked : [{ date: date, meal: meal || '', category: meal || entry.category }];
    return { ...entry, servings: [...first, ...servings.filter((s) => !isClicked(s))] };
  }

  // 메뉴 이름(과 날짜, 끼니)으로 상세 시트 열기
  function openMenuDetail(name, options = {}) {
    if (opening) return Promise.resolve(); // 자료를 불러오는 동안 두 번 눌러도 시트는 하나만
    opening = true;
    return load()
      .then(({ index, menus }) => {
        const key = normalizeMenuName(name);
        const found = menus.find((m) => normalizeMenuName(m.name) === key) || { name: name, category: '', dates: [] };
        const entry = withClicked(found, options.date, options.meal);
        show(entry, index.find(entry.name));
      })
      .catch((error) => {
        console.error(error); // 자료 오류와 코드 오류를 구분할 수 있게 원인을 남김
        UI.openSheet({
          title: name,
          body: UI.callout({ variant: 'warn', title: '상세 정보를 열지 못했어요', text: '잠시 후 다시 시도해 주세요.' }),
          actions: UI.button({ label: '닫기', variant: 'primary', attrs: { 'data-sheet-close': true } }),
        });
      })
      .finally(() => {
        opening = false;
      });
  }

  window.MenuDetail = { LEVEL_TO_STATUS, load, show, certainty, servingsOf, formatServing, getMyAllergies };
  window.openMenuDetail = openMenuDetail;
})();
