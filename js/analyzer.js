// =====================================================================
// 문서 내용 분석: 문서 종류(소장·고소장) 판별, 당사자별 주소 찾기
//
// 사용법: const info = analyzeDocument(text, finder);
//   finder 는 matcher.js 의 createCourtFinder(...) 결과 (시·도, 시·군·구 이름 목록을 씀)
//
// 결과 예:
//   { docType: '소장',
//     parties: [ { role: '피고', side: 'defendant', name: '이을녀',
//                  address: '서울특별시 서초구 서초대로 219', kind: '주소',
//                  loc: { sido: '서울특별시', sigungu: '서초구', gu: null } }, ... ],
//     claim: { money: true, realEstate: false } }
// =====================================================================
(function (root) {
  'use strict';

  // 당사자 이름표. 위에서부터 먼저 맞춰 봅니다 ('피고소인'을 '피고'보다 먼저).
  const ROLES = [
    { re: '피\\s*고\\s*소\\s*인', role: '피고소인', side: 'defendant' },
    { re: '피\\s*고\\s*발\\s*인', role: '피고발인', side: 'defendant' },
    { re: '피\\s*신\\s*청\\s*인', role: '피신청인', side: 'defendant' },
    { re: '고\\s*소\\s*인', role: '고소인', side: 'plaintiff' },
    { re: '고\\s*발\\s*인', role: '고발인', side: 'plaintiff' },
    { re: '피\\s*고(?!\\s*인)', role: '피고', side: 'defendant' },
    { re: '원\\s*고(?!\\s*료)', role: '원고', side: 'plaintiff' },
    { re: '채\\s*무\\s*자', role: '채무자', side: 'defendant' },
    { re: '채\\s*권\\s*자', role: '채권자', side: 'plaintiff' },
    { re: '신\\s*청\\s*인', role: '신청인', side: 'plaintiff' }
  ];
  // 당사자 본인 주소가 아닌 것을 알려주는 표시
  const AGENT_RE = '소\\s*송\\s*대\\s*리\\s*인|대\\s*리\\s*인|법\\s*무\\s*법\\s*인|법\\s*률\\s*사\\s*무\\s*소|변\\s*호\\s*사(?!\\s*비)';
  const SERVICE_RE = '송\\s*달\\s*장\\s*소|송\\s*달\\s*주\\s*소';
  const IGNORE_RE = '등\\s*록\\s*기\\s*준\\s*지|본\\s*적';
  const ADDR_LABEL_RE = '주\\s*소(?!\\s*지)';

  // 당사자 표시가 끝나고 본문이 시작되는 제목
  const BODY_START_RE = /청\s*구\s*취\s*지|신\s*청\s*취\s*지|고\s*소\s*취\s*지|고\s*발\s*취\s*지|범\s*죄\s*사\s*실|고\s*소\s*사\s*실|고\s*소\s*이\s*유|청\s*구\s*원\s*인/;

  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // PDF에서 흔한 띄어쓰기 깨짐 정리: "101 동" → "101동", 줄 끝 공백 등
  function normalize(text) {
    return text
      .replace(/\r\n?/g, '\n')
      .replace(/[\u00a0\u3000]/g, ' ')
      .replace(/(\d)\s+(동|호|층|번지|번길|길|가)(?![가-힣])/g, '$1$2')
      .replace(/[ \t]+/g, ' ');
  }

  // ------------------------------------------------------------------
  // 문서 종류
  // ------------------------------------------------------------------
  function detectType(text) {
    const head = text.slice(0, 600).replace(/\s/g, '');
    const all = text.replace(/\s/g, '');
    if (/고소장/.test(head)) return '고소장';
    if (/고발장/.test(head)) return '고발장';
    if (/(^|[^고])소장/.test(head)) return '소장';
    if (/피고소인/.test(all)) return '고소장';
    if (/피고발인/.test(all)) return '고발장';
    if (/원고/.test(all) && /피고/.test(all)) return '소장';
    return null;
  }

  function createAnalyzer(finder) {
    // 시·도 이름(정식+다른 이름)과 시·군·구 이름 목록 → 주소를 알아보는 규칙
    const sidoNames = new Set();
    const sidoData = root.COURTS_DATA ? root.COURTS_DATA.시도_다른이름 : null;
    if (sidoData) for (const [k, v] of Object.entries(sidoData)) { sidoNames.add(k); v.forEach(a => sidoNames.add(a)); }
    const sigungu = finder.allSigungu().concat(['세종시']);
    const byLen = arr => [...arr].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
    const SIDO = byLen(sidoNames);
    const SGG = byLen(sigungu);

    // 시·도와 시·군·구가 붙어 있으면 띄우기 ("서울특별시서초구" → "서울특별시 서초구")
    const glueRe = new RegExp(`(${SIDO})(?=(${SGG}))`, 'g');
    // 주소 시작: [시·도] 시·군·구 [구]
    const addrRe = new RegExp(
      `(?<![가-힣])(?:(${SIDO})\\s*)?(${SGG})(?:\\s*([가-힣]{1,5}구)(?![가-힣]))?(?![가-힣])`, 'g');
    // 그 뒤에 도로명·동·번지 같은 주소다운 내용이 와야 진짜 주소로 봄
    const tailRe = /^[\s,]*([가-힣]{1,8}(읍|면)\s)?([가-힣0-9·.]{1,20}(로|길|대로)\s*\d|[가-힣0-9]{1,10}(동|가|리)(\s|\d|$)|[가-힣0-9]{1,10}(읍|면)\s)/;

    function prep(text) { return normalize(text).replace(glueRe, '$1 '); }

    // 글 속의 모든 주소 후보 찾기
    function findAddresses(text) {
      const out = [];
      addrRe.lastIndex = 0;
      let m;
      while ((m = addrRe.exec(text))) {
        const after = text.slice(addrRe.lastIndex, addrRe.lastIndex + 40);
        const sido = m[1] || null, sgg = m[2] === '세종시' ? '세종특별자치시' : m[2];
        if (!tailRe.test(after) && !(sido && sgg)) continue;  // 주소답지 않으면 건너뜀
        // 주소 전체: 줄 끝까지 (괄호 안 동 이름은 포함, 전화번호 등은 잘라냄)
        let end = text.indexOf('\n', m.index); if (end < 0) end = text.length;
        let full = text.slice(m.index, end);
        // 다음 줄이 "202호", "3층" 처럼 이어지는 경우 붙이기
        const next = text.slice(end + 1).match(/^\s*(\d+\s*(호|층|동)[^\n]{0,20})/);
        if (next) full += ' ' + next[1];
        full = full.split(/\s(전화|연락처|휴대|전자우편|이메일|팩스|송달|등록기준지|주민등록|생년월일|사건본인|대표자|대표이사)/)[0]
          .replace(/\t.*$/, '').replace(/[\s,]+$/, '').slice(0, 90);
        out.push({ index: m.index, address: full.trim(), loc: { sido, sigungu: sgg, gu: m[3] || null } });
      }
      return out;
    }

    // 이름표(원고·피고·대리인·송달장소 등) 위치 찾기
    function findLabels(text) {
      const labels = [];
      const roleRe = new RegExp(ROLES.map(r => `(${r.re})`).join('|') + `|(${AGENT_RE})|(${SERVICE_RE})|(${IGNORE_RE})|(${ADDR_LABEL_RE})`, 'g');
      let m;
      while ((m = roleRe.exec(text))) {
        // 문장 안의 "피고는", "원고에게" 같은 말은 이름표가 아님 (단, 대리인 등은 그대로)
        const tail = text.slice(roleRe.lastIndex, roleRe.lastIndex + 2);
        const idx = m.slice(1).findIndex(Boolean);
        if (idx < ROLES.length) {
          if (/^(는|가|에게|의|을|를|와|과|측|들|께서)/.test(tail.replace(/^\s/, ''))) continue;
          labels.push({ index: m.index, end: roleRe.lastIndex, type: 'role', ...ROLES[idx] });
        } else if (idx === ROLES.length) labels.push({ index: m.index, end: roleRe.lastIndex, type: 'agent' });
        else if (idx === ROLES.length + 1) labels.push({ index: m.index, end: roleRe.lastIndex, type: 'service' });
        else if (idx === ROLES.length + 2) labels.push({ index: m.index, end: roleRe.lastIndex, type: 'ignore' });
        else labels.push({ index: m.index, end: roleRe.lastIndex, type: 'addr' });
      }
      // "2. 박병정"처럼 번호로 시작하는 줄 = 같은 이름표 아래의 다음 사람
      const personRe = /(^|\n)[ \t]*\d{1,2}\s*[.)]\s*(?=[가-힣㈜(])/g;
      while ((m = personRe.exec(text))) {
        const start = m.index + m[1].length;
        labels.push({ index: start, end: personRe.lastIndex, type: 'person' });
      }
      return labels.sort((a, b) => a.index - b.index);
    }

    // 이름표 바로 뒤의 사람·회사 이름 (참고용)
    function nameAfter(text, label) {
      const s = text.slice(label.end, label.end + 40).replace(/^[\s:：\d.)]+/, '');
      const m = s.match(/^((주식회사|유한회사|사단법인|재단법인|\(주\)|㈜)\s*)?[가-힣A-Za-z○◯◎OＯX×*]{2,15}(\s*(주식회사|㈜|\(주\)))?/);
      return m ? m[0].trim() : null;
    }

    function analyze(rawText) {
      const text = prep(rawText);
      const docType = detectType(text);

      // 당사자 표시 부분 (본문 제목 전까지). 제목을 못 찾으면 앞부분 3000자
      const bm = text.slice(50).search(BODY_START_RE);
      const headEnd = bm >= 0 ? bm + 50 : Math.min(text.length, 3000);
      const head = text.slice(0, headEnd);
      const body = text.slice(headEnd);

      const labels = findLabels(head);
      const parties = [];
      for (const a of findAddresses(head)) {
        // 이 주소 바로 앞의 이름표
        const before = labels.filter(l => l.end <= a.index);
        // '주소' 표시는 바로 앞의 등록기준지만 무효로 하고, 대리인 표시는 그대로 둠
        const lastAny = before.filter(l => l.type !== 'person').pop();
        const real = before.filter(l => l.type !== 'addr' && l.type !== 'person');
        let last = real[real.length - 1];
        if (last && last.type === 'ignore' && lastAny && lastAny.type === 'addr') last = { type: 'role' };
        const role = [...before].reverse().find(l => l.type === 'role');
        // 이름표 뒤에 번호 붙은 새 사람이 나왔으면, 그 사람 기준으로 다시 봄
        const person = [...before].reverse().find(l => l.type === 'person');
        const newPerson = person && role && person.index > role.index && (!last || person.index > last.index);
        if (newPerson) last = { type: 'role' };
        if (!role || !last) continue;
        if (last.type === 'agent' || last.type === 'ignore') continue;  // 대리인 사무소, 등록기준지
        parties.push({
          role: role.role,
          side: role.side,
          name: nameAfter(head, person && role && person.index > role.index ? person : role),
          address: a.address,
          kind: last.type === 'service' ? '송달장소' : '주소',
          loc: a.loc
        });
      }

      // 같은 사람의 같은 주소가 두 번 잡힌 경우 정리
      const seen = new Set();
      const uniq = parties.filter(p => {
        const k = p.role + '|' + p.address;
        if (seen.has(k)) return false; seen.add(k); return true;
      });

      // 청구 내용 힌트 (다른 관할 안내용)
      const purpose = body.slice(0, 1500).replace(/\s/g, '');
      const claim = {
        money: /지급하라|지급한다|금원을|원을지급/.test(purpose),
        realEstate: /소유권이전등기|소유권말소|근저당권|인도하라|명도|건물을철거|토지를|부동산/.test(purpose)
      };

      return { docType, parties: uniq, claim };
    }

    // 사용자가 직접 입력한 주소: 도로명이 없어도 시·군·구만 있으면 인정
    function parseLocation(addr) {
      const t = prep(addr || '');
      addrRe.lastIndex = 0;
      const m = addrRe.exec(t);
      if (!m) return null;
      return { sido: m[1] || null, sigungu: m[2] === '세종시' ? '세종특별자치시' : m[2], gu: m[3] || null };
    }

    return { analyze, parseLocation, findAddresses: t => findAddresses(prep(t)) };
  }

  function analyzeDocument(text, finder) { return createAnalyzer(finder).analyze(text); }

  root.createAnalyzer = createAnalyzer;
  root.analyzeDocument = analyzeDocument;
  if (typeof module !== 'undefined') module.exports = { createAnalyzer, analyzeDocument, detectType };
})(typeof window !== 'undefined' ? window : globalThis);
