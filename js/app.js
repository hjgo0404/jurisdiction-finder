// =====================================================================
// 화면 동작: 파일 받기 → 글자 읽기(reader) → 주소 찾기(analyzer)
//            → 관할 판단(jurisdiction) → 결과 보여주기
// =====================================================================

const $ = id => document.getElementById(id);
const drop = $('drop'), fileInput = $('fileInput'), statusBox = $('status');
const result = $('result'), docTypeTag = $('docType'), resultHint = $('resultHint');
const answer = $('answer'), pick = $('pick'), notice = $('notice');
const addrForm = $('addrForm'), addrInput = $('addrInput'), addrLabel = $('addrLabel'), addrMsg = $('addrMsg');
const alt = $('alt'), altList = $('altList'), copyBtn = $('copyBtn'), resetBtn = $('resetBtn');
const found = $('found'), foundList = $('foundList');
const textView = $('textView'), textOut = $('textOut');

const ALLOWED = ['pdf', 'docx', 'hwp', 'hwpx'];

// 관할 표와 분석기 준비 (오늘 날짜 기준으로 예정된 변경까지 반영)
const finder = createCourtFinder(window.COURTS_DATA);
const analyzer = createAnalyzer(finder);

let current = null;   // 지금 보고 있는 문서의 분석 결과
let busy = false;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showStatus(html, isError = false) {
  statusBox.innerHTML = html;
  statusBox.classList.toggle('error', isError);
  statusBox.hidden = false;
}

function hideAll() {
  [result, found, textView, statusBox].forEach(el => { el.hidden = true; });
  textView.open = false;
}

// ---------------------------------------------------------------------
// 결과 그리기
// ---------------------------------------------------------------------
function render(overrideLoc) {
  const r = decideJurisdiction(current.info, finder, overrideLoc);
  current.last = r;

  docTypeTag.textContent = r.docType;
  resultHint.textContent = r.criminal ? '형사 · 피고소인 주소 기준' : '민사 · 피고 주소 기준';
  if (!overrideLoc) addrInput.value = r.address;
  addrLabel.innerHTML = r.address || overrideLoc
    ? `${escapeHtml(r.defRole)} 주소 <span class="muted">(틀렸다면 고친 뒤 ‘다시 찾기’)</span>`
    : `${escapeHtml(r.defRole)} 주소를 입력해 주세요`;
  pick.hidden = true; notice.hidden = true; alt.hidden = true;
  copyBtn.hidden = r.status !== 'ok';

  if (r.status === 'ok') {
    answer.innerHTML = `
      <div class="answer-label">${escapeHtml(r.main.label)}</div>
      <div class="answer-main">${escapeHtml(r.main.name)}</div>
      <div class="answer-why">근거: ${r.main.why}</div>
      ${r.main.sub ? `<div class="answer-sub">${escapeHtml(r.main.sub)}</div>` : ''}
      ${r.warn ? `<div class="answer-warn">⚠️ ${r.warn}</div>` : ''}`;
    if (r.notice) { notice.innerHTML = `<b>제출처 안내</b> ${r.notice}`; notice.hidden = false; }
    if (r.alts.length) {
      altList.innerHTML = r.alts.map(a => `<li><b>${escapeHtml(a.name)}</b><span>${escapeHtml(a.why)}</span></li>`).join('');
      alt.hidden = false;
    }
  } else if (r.status === 'ambiguous') {
    answer.innerHTML = `
      <div class="answer-label">${r.criminal ? '관할 공소청' : '관할 법원'}</div>
      <div class="answer-q">${r.needGu ? '구에 따라 관할이 다릅니다. 어느 구인가요?' : '주소에 시·도가 없어 여러 곳이 가능합니다. 어디인가요?'}</div>`;
    pick.innerHTML = r.candidates.map((c, i) =>
      `<button type="button" class="pick-btn" data-i="${i}"><b>${escapeHtml(c.place)}</b><span>${escapeHtml(r.criminal ? c.prosecutor : c.court)}</span></button>`).join('');
    pick.hidden = false;
    pick.onclick = e => {
      const b = e.target.closest('.pick-btn'); if (!b) return;
      const c = r.candidates[+b.dataset.i];
      // 입력칸 주소에 고른 시·도(또는 구)를 채워 넣기
      let v = addrInput.value.trim();
      const before = analyzer.parseLocation(v);
      if (c.loc.gu && !(before && before.gu)) v = v.replace(c.loc.sigungu, `${c.loc.sigungu} ${c.loc.gu}`);
      if (!(before && before.sido)) v = `${c.loc.sido} ${v}`;
      addrInput.value = v;
      render(c.loc);
    };
  } else if (r.status === 'notfound') {
    answer.innerHTML = `
      <div class="answer-label">관할을 찾지 못했습니다</div>
      <div class="answer-q">찾은 주소가 관할 표에 없는 지역입니다. 아래에서 주소를 고쳐 주세요.</div>`;
  } else {
    answer.innerHTML = `
      <div class="answer-label">주소를 찾지 못했습니다</div>
      <div class="answer-q">문서에서 ${escapeHtml(r.defRole)}의 주소를 찾지 못했습니다. 아래에 주소를 입력하면 바로 찾아 드립니다.</div>`;
  }
  result.hidden = false;
}

// 문서에서 찾은 당사자 목록 (참고용)
function renderFound(info) {
  if (!info.parties.length) { found.hidden = true; return; }
  foundList.innerHTML = info.parties.map(p => `
    <li>
      <span class="role ${p.side === 'defendant' ? 'def' : ''}">${escapeHtml(p.role)}${p.name ? `<small>${escapeHtml(p.name)}</small>` : ''}</span>
      <span class="addr-text">${escapeHtml(p.address)}${p.kind === '송달장소' ? ' <small class="muted">(송달장소)</small>' : ''}</span>
    </li>`).join('');
  found.hidden = false;
}

// ---------------------------------------------------------------------
// 파일 처리
// ---------------------------------------------------------------------
async function handleFile(file) {
  if (!file || busy) return;
  const ext = file.name.split('.').pop().toLowerCase();
  hideAll();

  if (!ALLOWED.includes(ext) && ext !== 'doc') {
    showStatus(`⚠️ <span>지원하지 않는 파일입니다: <b>${escapeHtml(file.name)}</b> — PDF, DOCX, HWP, HWPX 파일을 올려 주세요.</span>`, true);
    return;
  }

  busy = true;
  showStatus(`<span class="spinner"></span><span><b>${escapeHtml(file.name)}</b> 읽는 중…</span>`);
  try {
    const { text, pages } = await readDocument(file);
    const count = text.replace(/\s/g, '').length.toLocaleString('ko-KR');
    showStatus(`<span class="ok">✓</span><span><b>${escapeHtml(file.name)}</b> — 글자 ${count}자를 읽었습니다${pages ? ` · ${pages}쪽` : ''}</span>`);
    textOut.textContent = text;
    textView.hidden = false;

    current = { info: analyzer.analyze(text) };
    addrMsg.hidden = true;
    render(null);
    renderFound(current.info);
    result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    const msg = e instanceof ReadError ? e.message : '파일을 읽는 중 문제가 생겼습니다.';
    showStatus(`⚠️ <span><b>${escapeHtml(file.name)}</b> — ${escapeHtml(msg)}</span>`, true);
  } finally {
    busy = false;
    fileInput.value = '';
  }
}

// 주소 고쳐서 다시 찾기
addrForm.addEventListener('submit', e => {
  e.preventDefault();
  const loc = analyzer.parseLocation(addrInput.value);
  if (!loc) {
    addrMsg.textContent = '주소에서 시·군·구를 찾지 못했습니다. 예) 서울특별시 서초구 서초대로 219';
    addrMsg.hidden = false;
    return;
  }
  addrMsg.hidden = true;
  render(loc);
});

// 결과 복사 (메모·업무일지에 붙여넣기용)
copyBtn.addEventListener('click', async () => {
  const r = current && current.last;
  if (!r || r.status !== 'ok') return;
  const strip = h => h.replace(/<[^>]+>/g, '');
  const lines = [`[${r.docType}] ${r.main.label}: ${r.main.name}`, `근거: ${strip(r.main.why)}`, `주소: ${addrInput.value}`];
  if (r.main.sub) lines.push(r.main.sub);
  r.alts.forEach(a => lines.push(`다른 관할: ${a.name} — ${a.why}`));
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    copyBtn.textContent = '복사했습니다 ✓';
  } catch {
    copyBtn.textContent = '복사 실패';
  }
  setTimeout(() => { copyBtn.textContent = '결과 복사'; }, 1600);
});

// 키보드로도 파일 선택 (Tab으로 이동 후 Enter 또는 스페이스)
drop.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});

// 클릭해서 선택
fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));

// 끌어다 놓기
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));

// 화면 어디에 떨어뜨려도 브라우저가 파일을 열어버리지 않게 막고, 대신 읽기
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); if (!drop.contains(e.target) && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });

// 다른 파일 확인
resetBtn.addEventListener('click', () => {
  hideAll();
  current = null;
  fileInput.value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
