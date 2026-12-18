// 화면 동작: 파일 받기 → 상태 표시 → 결과 보여주기
// (4단계: 글자를 읽고 당사자 주소를 찾아 보여줍니다. 관할 결과 화면은 다음 단계에서 연결합니다.)

const drop = document.getElementById('drop');
const fileInput = document.getElementById('fileInput');
const statusBox = document.getElementById('status');
const result = document.getElementById('result');
const resetBtn = document.getElementById('resetBtn');

const ALLOWED = ['pdf', 'docx', 'hwp', 'hwpx'];

function showStatus(html, isError = false) {
  statusBox.innerHTML = html;
  statusBox.classList.toggle('error', isError);
  statusBox.hidden = false;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const textView = document.getElementById('textView');
const found = document.getElementById('found');
const foundType = document.getElementById('foundType');
const foundList = document.getElementById('foundList');

// 관할 표와 문서 분석기 준비
const finder = createCourtFinder(window.COURTS_DATA);
const analyzer = createAnalyzer(finder);

function locText(loc) {
  const r = finder.lookup(loc.sido, loc.sigungu, loc.gu);
  const where = [loc.sido, loc.sigungu, loc.gu].filter(Boolean).join(' ');
  if (!r) return `${escapeHtml(where)} · <span class="warn">관할 표에서 찾지 못함</span>`;
  if (r.ambiguous) return `${escapeHtml(where)} · <span class="warn">${r.needGu ? '구 이름이 필요함' : '시·도가 없어 여러 곳 가능'}</span>`;
  return `지역 <b>${escapeHtml(r.sido + ' ' + r.area)}</b>`;
}

function showFound(info) {
  foundType.textContent = info.docType || '문서 종류 모름';
  const rows = info.parties.map(p => `
    <li>
      <span class="role ${p.side === 'defendant' ? 'def' : ''}">${escapeHtml(p.role)}${p.name ? `<small>${escapeHtml(p.name)}</small>` : ''}</span>
      <span class="addr-text">${escapeHtml(p.address)}${p.kind === '송달장소' ? ' <small class="muted">(송달장소)</small>' : ''}</span>
      <span class="loc">${locText(p.loc)}</span>
    </li>`);
  if (!info.parties.some(p => p.side === 'defendant')) {
    rows.push('<li class="empty">피고·피고소인의 주소를 찾지 못했습니다. 다음 단계에서 주소를 직접 입력할 수 있게 됩니다.</li>');
  }
  foundList.innerHTML = rows.join('');
  found.hidden = false;
}
const textOut = document.getElementById('textOut');

let busy = false;

async function handleFile(file) {
  if (!file || busy) return;
  const ext = file.name.split('.').pop().toLowerCase();
  result.hidden = true;
  textView.hidden = true;
  textView.open = false;
  found.hidden = true;

  if (!ALLOWED.includes(ext) && ext !== 'doc') {
    showStatus(`지원하지 않는 파일입니다: <b>${escapeHtml(file.name)}</b> — PDF, DOCX, HWP, HWPX 파일을 올려 주세요.`, true);
    return;
  }

  busy = true;
  showStatus(`<span class="spinner"></span><span><b>${escapeHtml(file.name)}</b> 읽는 중…</span>`);
  try {
    const { text, pages } = await readDocument(file);
    const count = text.replace(/\s/g, '').length.toLocaleString('ko-KR');
    const pageInfo = pages ? ` · ${pages}쪽` : '';
    showStatus(`<span class="ok">✓</span><span><b>${escapeHtml(file.name)}</b> — 글자 ${count}자를 읽었습니다${pageInfo}</span>`);
    textOut.textContent = text;
    textView.hidden = false;
    showFound(analyzer.analyze(text));
  } catch (e) {
    const msg = e instanceof ReadError ? e.message : '파일을 읽는 중 문제가 생겼습니다.';
    showStatus(`⚠️ <span><b>${escapeHtml(file.name)}</b> — ${escapeHtml(msg)}</span>`, true);
  } finally {
    busy = false;
    fileInput.value = '';
  }
}

// 클릭해서 선택
fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));

// 끌어다 놓기
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
  e.preventDefault();
  drop.classList.add('over');
}));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
  e.preventDefault();
  drop.classList.remove('over');
}));
drop.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));

// 화면 어디에 떨어뜨려도 브라우저가 파일을 열어버리지 않게 막기
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

// 다른 파일 확인
resetBtn.addEventListener('click', () => {
  result.hidden = true;
  statusBox.hidden = true;
  textView.hidden = true;
  found.hidden = true;
  fileInput.value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
