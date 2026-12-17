// 화면 동작: 파일 받기 → 상태 표시 → 결과 보여주기
// (1단계: 파일 받기와 화면 전환만. 실제 분석은 다음 단계에서 연결합니다.)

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

function handleFile(file) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  result.hidden = true;

  if (!ALLOWED.includes(ext)) {
    showStatus(`지원하지 않는 파일입니다: <b>${escapeHtml(file.name)}</b> — PDF, DOCX, HWP, HWPX 파일을 올려 주세요.`, true);
    return;
  }

  showStatus(`<span class="spinner"></span><span><b>${escapeHtml(file.name)}</b> 읽는 중…</span>`);

  // 1단계 임시 동작: 잠깐 뒤 예시 결과를 보여줍니다.
  setTimeout(() => {
    showStatus(`📄 <b>${escapeHtml(file.name)}</b>`);
    result.hidden = false;
    result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 600);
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
  fileInput.value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
