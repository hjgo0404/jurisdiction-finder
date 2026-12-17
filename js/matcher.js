// =====================================================================
// 관할 표(data/courts.json)에서 주소에 맞는 법원·공소청 찾기
//
// 사용법:
//   const finder = createCourtFinder(courtsJson);          // 오늘 날짜 기준
//   finder.lookup('경기도', '성남시')                        // → { court: '수원지방법원 성남지원', ... }
//   finder.lookup('경상남도', '창원시', '마산합포구')
// =====================================================================
(function (root) {
  'use strict';

  function todayStr(d) {
    const z = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
  }

  // 법원 이름 → 공소청 이름 (공소청법 제3조: 법원·지원에 대응하여 설치)
  //   수원지방법원 성남지원 → 수원지방공소청 성남지청
  function prosecutorName(court) {
    return court.replace('지방법원', '지방공소청').replace(/지원$/, '지청');
  }

  function createCourtFinder(data, date) {
    const today = todayStr(date || new Date());
    const courts = JSON.parse(JSON.stringify(data.법원)); // 원본은 건드리지 않음
    const applied = [];

    // 1) 시행일이 지난 '예정된 변경' 반영
    for (const ch of data.예정된_변경 || []) {
      if (ch.시행일 > today) continue;
      applied.push(ch);
      for (const [newCourt, info] of Object.entries(ch.옮김 || {})) {
        // 다른 법원 목록에서 해당 지역을 빼고
        for (const [sido, list] of Object.entries(info.관할)) {
          for (const c of Object.values(courts)) {
            if (c.관할[sido]) c.관할[sido] = c.관할[sido].filter(g => !list.includes(g));
          }
        }
        // 새 법원에 넣기
        const target = courts[newCourt] || (courts[newCourt] = { 고등법원: info.고등법원, 관할: {} });
        target.고등법원 = info.고등법원 || target.고등법원;
        for (const [sido, list] of Object.entries(info.관할)) {
          target.관할[sido] = [...new Set([...(target.관할[sido] || []), ...list])];
        }
      }
      for (const [c, high] of Object.entries(ch.고등법원_변경 || {})) if (courts[c]) courts[c].고등법원 = high;
    }

    // 2) "시도|시군구" → 법원 색인 만들기
    const index = new Map();
    for (const [court, info] of Object.entries(courts)) {
      for (const [sido, list] of Object.entries(info.관할)) {
        for (const area of list) index.set(`${sido}|${area}`, court);
      }
    }

    // 3) 시·도 다른 이름 정리 (예: '경기' → '경기도', '강원도' → '강원특별자치도')
    const sidoAlias = new Map();
    for (const [official, aliases] of Object.entries(data.시도_다른이름 || {})) {
      sidoAlias.set(official, official);
      for (const a of aliases) sidoAlias.set(a, official);
    }
    const normalizeSido = s => (s ? sidoAlias.get(s.replace(/\s/g, '')) || null : null);

    // 시·군·구 이름 → 어느 시·도에 있는지 (시·도 없이 '성남시'만 적힌 주소 대비)
    const sigunguToSido = new Map();
    for (const key of index.keys()) {
      const [sido, area] = key.split('|');
      const name = area.split(' ')[0];
      if (!sigunguToSido.has(name)) sigunguToSido.set(name, new Set());
      sigunguToSido.get(name).add(sido);
    }

    function result(court, sido, area) {
      return {
        court,
        highCourt: courts[court].고등법원,
        prosecutor: prosecutorName(court),
        sido,
        area,
        oldName: (data.예전_지역이름 || {})[`${sido} ${area.split(' ')[0]}`] || null
      };
    }

    /**
     * @param sido    시·도 (없으면 null) — 예: '서울특별시', '경기', '강원도'
     * @param sigungu 시·군·구 — 예: '서초구', '성남시', '창원시'
     * @param gu      (선택) 시 안의 구 — 예: '마산합포구'
     * @returns 찾으면 결과, 못 찾으면 null, 시·도가 없어 여러 곳이 가능하면 { ambiguous: [...] }
     */
    function lookup(sido, sigungu, gu) {
      if (!sigungu) return null;
      sigungu = sigungu.replace(/\s/g, '');
      let sidoN = normalizeSido(sido);

      // 세종특별자치시는 시·군·구가 없음
      if (sidoN === '세종특별자치시' || sigungu === '세종특별자치시' || sigungu === '세종시') {
        const c = index.get('세종특별자치시|세종특별자치시');
        return c ? result(c, '세종특별자치시', '세종특별자치시') : null;
      }

      if (!sidoN) {
        const cands = [...(sigunguToSido.get(sigungu) || [])];
        if (cands.length === 1) sidoN = cands[0];
        else if (cands.length > 1) return { ambiguous: cands.map(s => lookup(s, sigungu, gu)).filter(Boolean) };
        else return null;
      }

      if (gu) {
        const c = index.get(`${sidoN}|${sigungu} ${gu}`);
        if (c) return result(c, sidoN, `${sigungu} ${gu}`);
      }
      const c = index.get(`${sidoN}|${sigungu}`);
      if (c) return result(c, sidoN, sigungu);

      // 창원시처럼 구마다 관할이 다른데 구를 모르는 경우
      const parts = [...index.keys()].filter(k => k.startsWith(`${sidoN}|${sigungu} `));
      if (parts.length) {
        const list = parts.map(k => result(index.get(k), sidoN, k.split('|')[1]));
        const unique = [...new Set(list.map(r => r.court))];
        return unique.length === 1 ? list[0] : { ambiguous: list, needGu: true };
      }
      return null;
    }

    return {
      lookup,
      normalizeSido,
      today,
      applied: applied.map(c => `${c.시행일} ${c.내용}`),
      isSido: s => !!normalizeSido(s),
      isSigungu: s => sigunguToSido.has(s),
      allSigungu: () => [...sigunguToSido.keys()],
      courtNames: () => Object.keys(courts)
    };
  }

  root.createCourtFinder = createCourtFinder;
  root.prosecutorName = prosecutorName;
  if (typeof module !== 'undefined') module.exports = { createCourtFinder, prosecutorName };
})(typeof window !== 'undefined' ? window : globalThis);
