// 화면 동작: 파일 받기 → 상태 표시 → 결과 보여주기
// (2단계: 파일에서 글자를 읽어 보여줍니다. 관할 판단은 다음 단계에서 연결합니다.)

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
const textOut = document.getElementById('textOut');

let busy = false;

async function handleFile(file) {
  if (!file || busy) return;
  const ext = file.name.split('.').pop().toLowerCase();
  result.hidden = true;
  textView.hidden = true;
  textView.open = false;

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
    // 관할 판단은 다음 단계에서 연결됩니다.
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
  fileInput.value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
