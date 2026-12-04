/*
 * 메뉴 검색 화면 (Figma 06)
 * 담당: 장은서
 * 사용: js/ui.js (UI), js/constants.js (SM), js/lookup.js (checkMenu, normalizeMenuName),
 *       js/detail.js (MenuDetail: 자료 불러오기와 상세 시트)
 */
(function () {
  'use strict';

  const inputSlot = document.getElementById('search-input');
  const noticeSlot = document.getElementById('search-notice');
  const resultsSlot = document.getElementById('search-results');
  const summarySlot = document.getElementById('search-summary');
  const chipsSlot = document.getElementById('search-chips');
  const guideSlot = document.getElementById('search-guide');

  const { LEVEL_TO_STATUS, servingsOf, formatServing, getMyAllergies, certainty } = MenuDetail;

  let currentMenus = [];
  let cafeteria = 'all'; // 식당 칩: 'all' 또는 SM.CAFETERIAS의 id

  // 결과 한 줄 설명: 식당 · 제공된 날, 확정(추정)/가능 성분 번호
  function buildDesc(entry, result) {
    const first = servingsOf(entry)[0];
    const where = first
      ? `신공학관 · ${formatServing(first)}`
      : `신공학관 ${entry.category} · 날짜 정보 없음`;
    const nums = (list) => list.map((a) => SM.circled(a.no)).join('');
    const parts = [];
    if (result.allergens.length) parts.push(`${certainty(result)} ${nums(result.allergens)}`);
    if (result.possibleFromName.length) parts.push(`가능 ${nums(result.possibleFromName)}`);
    if (!parts.length) parts.push('표시된 성분 없음');
    return [where, ...parts].join(' · ');
  }

  function buildMenu(index, entry) {
    const result = index.find(entry.name);
    const mine = getMyAllergies();
    const check = checkMenu(result, mine);
    return {
      id: entry.name,
      name: entry.name,
      key: normalizeMenuName(entry.name),
      cafeteria: 'engineering', // 지금은 신공학관 영양사 성분표만 있음. 다른 식당 자료가 생기면 여기서 구분
      desc: buildDesc(entry, result),
      entry: entry,
      result: result,
      // 알레르기를 설정하기 전에는 판정 배지를 숨김 (비교 대상이 없어서 "충돌 없음"이 안전처럼 보이는 것을 막음)
      status: mine.length ? LEVEL_TO_STATUS[check.level] : undefined,
      statusDetail: check.hits[0] ? check.hits[0].name : undefined,
    };
  }

  // 알레르기를 아직 설정하지 않았으면 설정 유도 안내 (이수빈님 식단 화면과 같은 문구)
  function renderNotice() {
    noticeSlot.innerHTML = getMyAllergies().length
      ? ''
      : UI.callout({
          variant: 'brand',
          title: '내 알레르기를 설정하면 메뉴마다 포함 여부를 알려드려요',
          text: '식약처 표시 대상 19종 중에서 고르면 됩니다. 로그인 없이 이 기기 브라우저에만 저장됩니다.',
          action: UI.button({ label: '알레르기 설정하기', variant: 'primary', icon: 'sliders', attrs: { 'data-open-settings': true } }),
        });
  }

  function renderEmpty() {
    const q = inputSlot.value.trim();
    const chosen = SM.CAFETERIAS.find((c) => c.id === cafeteria);
    // 선택한 식당의 자료가 아직 하나도 없으면 "검색 결과 없음"이 아니라 "준비 중" 안내 (식단 화면과 같은 문구)
    if (chosen && !currentMenus.some((m) => m.cafeteria === cafeteria)) {
      return UI.callout({
        variant: 'info',
        title: `${chosen.name} 자료는 준비 중입니다`,
        text: `지금은 신공학관 자료만 검색할 수 있어요. ${chosen.name}은 영양사님 자료를 받으면 추가할 예정이에요.`,
      });
    }
    return UI.callout({
      variant: 'info',
      title: q ? `‘${q}’ 검색 결과가 없어요` : '검색할 수 있는 메뉴가 없어요',
      text: '이번 주 식단과 영양사 성분표에 없는 메뉴일 수 있어요. 자료에 없다고 해서 알레르기 성분이 없다는 뜻은 아니니, 드시기 전 식당에 꼭 확인하세요.',
    });
  }

  // 검색어 요약 줄: 결과 개수와 판정 기준(내 알레르기)
  function renderSummary(count) {
    const q = inputSlot.value.trim();
    const mine = SM.ALLERGENS.filter((a) => getMyAllergies().includes(a.id));
    const basis = mine.length ? ` · 판정 기준: ${mine.map((a) => SM.allergenLabel(a.id)).join(', ')}` : '';
    summarySlot.textContent = (q ? `‘${q}’${josaWaGwa(q)} 비슷한 메뉴 ${count}개` : `전체 메뉴 ${count}개`) + basis;
  }

  // 식당 칩: 검색어에 맞는 메뉴의 식당별 개수를 같이 보여 줌
  function renderChips(matched) {
    const options = [{ id: 'all', name: '전체' }, ...SM.CAFETERIAS];
    // innerHTML로 다시 그리면 키보드 포커스가 사라지므로, 그리기 전에 포커스 있던 칩을 기억했다가 돌려 줌
    const focused = chipsSlot.contains(document.activeElement) ? document.activeElement.dataset.cafeteria : null;
    chipsSlot.innerHTML = options.map((c) => {
      const count = c.id === 'all' ? matched.length : matched.filter((m) => m.cafeteria === c.id).length;
      return `<button type="button" class="search-chip" data-cafeteria="${UI.esc(c.id)}" aria-pressed="${c.id === cafeteria}">${UI.esc(c.name)} <span class="search-chip__count">${count}</span></button>`;
    }).join('');
    if (focused) chipsSlot.querySelector(`[data-cafeteria="${focused}"]`)?.focus();
  }

  // 검색어 → 식당 칩 → 목록 순서로 한 번에 다시 그리기
  function refresh() {
    const matched = filterMenus(inputSlot.value);
    renderChips(matched);
    renderList(cafeteria === 'all' ? matched : matched.filter((m) => m.cafeteria === cafeteria));
  }

  function renderList(menus) {
    renderSummary(menus.length);
    resultsSlot.innerHTML = menus.length
      ? `<div class="search-results__list">${menus.map((m) => UI.menuItem(m)).join('')}</div>`
      : renderEmpty();
  }

  // 오타 검색 (Fuse.js). CDN을 못 불러온 경우에는 빈 결과 → 위의 포함 검색만으로 동작
  // ① 글자 단위 (threshold 0.34 ≈ 3글자당 1글자까지 틀려도 찾음)
  // ② ①에서 못 찾으면 한글 자모 단위 (NFD 분해: "돈까즈"는 "돈까스"와 자모 하나 차이)
  //    처음부터 자모로 비교하면 상관없는 메뉴가 섞여서 보조로만 사용
  function fuzzySearch(q) {
    if (typeof Fuse !== 'function') return [];
    // 점수가 같으면 짧은 이름 먼저 ("제욱볶음" → "제육볶음"이 "숯불맛매콤제육볶음"보다 앞)
    const byScoreThenLength = (a, b) =>
      Math.abs(a.score - b.score) > 1e-6 ? a.score - b.score : a.item.key.length - b.item.key.length;
    const search = (key, query, threshold) =>
      new Fuse(currentMenus, { keys: [key], threshold: threshold, ignoreLocation: true, includeScore: true })
        .search(query)
        .sort(byScoreThenLength)
        .map((r) => r.item);
    const bySyllable = search('key', q, 0.34);
    if (bySyllable.length) return bySyllable;
    const jamoKey = { name: 'jamo', getFn: (m) => m.key.normalize('NFD') };
    return search(jamoKey, q.normalize('NFD'), 0.3);
  }

  // 메뉴 이름 검색 (입력할 때마다 바로 반영)
  // 띄어쓰기·기호·표기 차이(돈가스/돈까스)는 무시하고, 못 찾으면 글자가 조금 다른 메뉴(오타)를 보여 줌
  function filterMenus(query) {
    const q = normalizeMenuName(query);
    if (!q) return currentMenus;
    const rank = (m) => (m.key === q ? 0 : m.key.startsWith(q) ? 1 : 2);
    const hits = currentMenus.filter((m) => m.key.includes(q)).sort((a, b) => rank(a) - rank(b));
    if (hits.length || q.length < 3) return hits;
    return fuzzySearch(q);
  }

  // 받침 유무에 따라 "와/과" 선택
  function josaWaGwa(word) {
    const last = word.charCodeAt(word.length - 1);
    const hasBatchim = last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 !== 0;
    return hasBatchim ? '과' : '와';
  }

  inputSlot.addEventListener('input', refresh);

  chipsSlot.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cafeteria]');
    if (!chip) return;
    cafeteria = chip.dataset.cafeteria;
    refresh();
  });

  // 검색 결과 클릭 시 상세 시트 열기 (식단 화면과 같은 공통 시트)
  resultsSlot.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-menu-id]');
    if (!btn) return;
    const menu = currentMenus.find((m) => m.id === btn.dataset.menuId);
    if (!menu) return;
    MenuDetail.show(menu.entry, menu.result);
  });

  // 설정 화면에서 내 알레르기를 바꾸면 판정도 다시 계산
  document.addEventListener('sm:allergens-changed', () => {
    currentMenus = currentMenus.map((m) => buildMenu(index, m.entry));
    renderNotice();
    refresh();
  });

  renderNotice();

  inputSlot.parentElement.insertAdjacentHTML('afterbegin', `<span class="search-box__icon" aria-hidden="true">${UI.icon('search', 18)}</span>`);
  guideSlot.innerHTML = UI.callout({
    variant: 'info',
    title: '검색은 이름이 비슷한 메뉴를 찾는 기능입니다',
    text: '알레르기 판정은 검색과 별개로, 메뉴에 연결된 성분 번호가 정확히 일치하는지로만 정합니다.',
  });

  let index = null;

  // 검색 대상: 이번 주 학식 메뉴 + 영양사 성분표 메뉴
  MenuDetail.load().then((data) => {
    index = data.index;
    currentMenus = data.menus.map((m) => buildMenu(index, m));
    refresh();
  }).catch((error) => {
    console.error(error);
    resultsSlot.innerHTML = UI.callout({
      variant: 'warn',
      title: '자료를 불러오지 못했어요',
      text: '잠시 후 다시 시도해 주세요. (로컬에서는 파일을 더블클릭하지 말고 Live Server로 열어 주세요)',
    });
  });
})();
