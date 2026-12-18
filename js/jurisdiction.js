// =====================================================================
// 관할 판단: 문서 분석 결과(analyzer.js) + 관할 표(matcher.js) → 화면에 보여줄 결론
//
// 사용법: const r = decideJurisdiction(info, finder, overrideLoc);
//   info        : analyzer 의 결과
//   overrideLoc : 사용자가 주소를 고쳤거나 후보를 골랐을 때의 지역 (없으면 null)
//
// 결과 r.status
//   'ok'        : 관할을 찾음 → r.main, r.alts, r.notice
//   'ambiguous' : 시·도가 없어 여러 곳 가능 → r.candidates 중에서 고르게 함
//   'notfound'  : 주소는 있는데 관할 표에서 못 찾음
//   'noaddress' : 피고·피고소인 주소가 없음
// =====================================================================
(function (root) {
  'use strict';

  const CRIMINAL = new Set(['고소장', '고발장']);
  const placeOf = r => `${r.sido} ${r.area}`.replace('세종특별자치시 세종특별자치시', '세종특별자치시');

  function decideJurisdiction(info, finder, overrideLoc) {
    const criminal = CRIMINAL.has(info.docType);
    const defendants = info.parties.filter(p => p.side === 'defendant');
    const plaintiffs = info.parties.filter(p => p.side === 'plaintiff');
    const defRole = criminal ? (info.docType === '고발장' ? '피고발인' : '피고소인') : '피고';

    // 관할의 기준이 되는 주소: 첫 번째 피고(피고소인)의 '주소' (없으면 송달장소)
    const primary = defendants.find(p => p.kind === '주소') || defendants[0] || null;

    const out = {
      criminal,
      docType: info.docType || '문서 종류 모름',
      defRole,
      primary,
      address: primary ? primary.address : '',
      status: null,
      main: null,
      alts: [],
      notice: null,
      candidates: null
    };

    const loc = overrideLoc || (primary && primary.loc);
    if (!loc) { out.status = 'noaddress'; return out; }

    const hit = finder.lookup(loc.sido, loc.sigungu, loc.gu);
    if (!hit) { out.status = 'notfound'; return out; }
    if (hit.ambiguous) {
      out.status = 'ambiguous';
      out.needGu = !!hit.needGu;
      // 폐지·개명된 옛 지역 이름(예: 인천 중구)은 후보에서 뺌
      const live = hit.ambiguous.filter(c => !c.oldName);
      out.candidates = (live.length ? live : hit.ambiguous).map(c => ({
        place: placeOf(c),
        loc: { sido: c.sido, sigungu: c.area.split(' ')[0], gu: c.area.split(' ')[1] || null },
        court: c.court,
        prosecutor: c.prosecutor
      }));
      return out;
    }

    out.status = 'ok';
    const who = primary && primary.name ? `${defRole}(${primary.name})` : defRole;
    const seen = new Set();

    if (!criminal) {
      // ---------------- 민사 소장 ----------------
      out.main = {
        label: '관할 법원',
        name: hit.court,
        why: `${who} 주소지 <b>${placeOf(hit)}</b> · 보통재판적 (민사소송법 제2조·제3조)`,
        sub: null
      };
      seen.add(hit.court);

      // 다른 피고들의 주소지 (관련재판적)
      if (!overrideLoc) {
        for (const d of defendants) {
          if (d === primary || d.kind !== '주소') continue;
          const r = finder.lookup(d.loc.sido, d.loc.sigungu, d.loc.gu);
          if (r && r.court && !seen.has(r.court)) {
            seen.add(r.court);
            out.alts.push({ name: r.court, why: `다른 피고${d.name ? `(${d.name})` : ''} 주소지 ${placeOf(r)} · 공동소송 관련재판적 (민사소송법 제25조 제2항)` });
          }
        }
      }
      // 금전 청구 → 원고 주소지 (의무이행지)
      const pl = plaintiffs.find(p => p.kind === '주소') || plaintiffs[0];
      if (info.claim.money && pl) {
        const r = finder.lookup(pl.loc.sido, pl.loc.sigungu, pl.loc.gu);
        if (r && r.court && !seen.has(r.court)) {
          seen.add(r.court);
          out.alts.push({ name: r.court, why: `원고 주소지 ${placeOf(r)} · 금전 지급 의무이행지 (민사소송법 제8조, 민법 제467조 제2항)` });
        }
      }
      if (info.claim.realEstate) {
        out.alts.push({ name: '부동산 소재지 법원', why: '부동산에 관한 소송 (민사소송법 제20조) — 부동산 주소로 다시 찾아 보세요' });
      }
    } else {
      // ---------------- 형사 고소장·고발장 ----------------
      out.main = {
        label: '관할 공소청 (옛 검찰청)',
        name: hit.prosecutor,
        why: `${who} 주소지 <b>${placeOf(hit)}</b> · 토지관할 (형사소송법 제4조 제1항)`,
        sub: `재판 관할 법원: ${hit.court}`
      };
      seen.add(hit.prosecutor);
      out.notice = `${info.docType === '고발장' ? '고발' : '고소'}장은 <b>경찰서(사법경찰관)</b>에 제출합니다 (형사소송법 제237조, 2026. 10. 2. 시행). ` +
        `${defRole} 주소지 또는 범죄지를 관할하는 경찰서에 내면 됩니다.`;

      if (!overrideLoc) {
        for (const d of defendants) {
          if (d === primary || d.kind !== '주소') continue;
          const r = finder.lookup(d.loc.sido, d.loc.sigungu, d.loc.gu);
          if (r && r.prosecutor && !seen.has(r.prosecutor)) {
            seen.add(r.prosecutor);
            out.alts.push({ name: r.prosecutor, why: `다른 ${defRole}${d.name ? `(${d.name})` : ''} 주소지 ${placeOf(r)} (형사소송법 제4조 제1항)` });
          }
        }
      }
      out.alts.push({ name: '범죄지 관할 공소청', why: '범죄가 일어난 곳의 공소청도 관할이 있습니다 (형사소송법 제4조 제1항) — 범죄지 주소로 다시 찾아 보세요' });
    }

    if (primary && primary.kind === '송달장소' && !overrideLoc) {
      out.warn = '문서에서 주소를 찾지 못해 <b>송달장소</b>를 기준으로 했습니다. 실제 주소가 다르면 고쳐 주세요.';
    }
    return out;
  }

  root.decideJurisdiction = decideJurisdiction;
  if (typeof module !== 'undefined') module.exports = { decideJurisdiction };
})(typeof window !== 'undefined' ? window : globalThis);
