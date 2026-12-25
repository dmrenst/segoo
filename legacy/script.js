/* ============================================================
   SCRIPT.JS — Daily Productivity Tracker
   ============================================================ */

/* ===== DARK MODE ===== */
(function() {
  const root = document.documentElement;
  const saved = localStorage.getItem('jadwalku-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  if (saved === 'dark' || (!saved && prefersDark)) {
    root.setAttribute('data-theme', 'dark');
  }
})();

function initThemeToggle() {
  const btn = document.getElementById('theme-toggle');
  const icon = document.getElementById('theme-icon');
  const root = document.documentElement;

  function applyTheme(dark) {
    if (dark) {
      root.setAttribute('data-theme', 'dark');
      icon.className = 'fa-solid fa-sun';
      localStorage.setItem('jadwalku-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
      icon.className = 'fa-solid fa-moon';
      localStorage.setItem('jadwalku-theme', 'light');
    }
  }

  // Set icon sesuai kondisi awal
  applyTheme(root.getAttribute('data-theme') === 'dark');

  btn.addEventListener('click', () => {
    applyTheme(root.getAttribute('data-theme') !== 'dark');
  });
}
/* ===== END DARK MODE ===== */

/* --- STRUKTUR DATA --- */
let schedule = [
  { period: 'pagi',  tasks: [] },
  { period: 'siang', tasks: [] },
  { period: 'sore',  tasks: [] },
  { period: 'malam', tasks: [] }
];
let currentStreak = 0;

const KEY_SCHEDULE       = 'dpt_schedule';
const KEY_STREAK         = 'dpt_streak';
const KEY_LAST_DATE      = 'dpt_last_date';
const KEY_STREAK_DATE    = 'dpt_streak_date';
const KEY_SUPPRESS_UNTIL = 'dpt_suppress_until';

/* --- HELPERS --- */
function getTodayString() { return new Date().toLocaleDateString('sv-SE'); }
function getCurrentHour() { return new Date().getHours(); }
function generateId() { return `task_${Date.now()}_${Math.floor(Math.random() * 9999)}`; }

function showToast(msg, dur = 2500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  t.classList.add('show');
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.classList.add('hidden'), 280);
  }, dur);
}

/* --- LOCAL STORAGE --- */
function saveSchedule() { localStorage.setItem(KEY_SCHEDULE, JSON.stringify(schedule)); }
function loadSchedule() {
  const saved = localStorage.getItem(KEY_SCHEDULE);
  if (!saved) return;
  const parsed = JSON.parse(saved);
  schedule.forEach(slot => {
    const found = parsed.find(p => p.period === slot.period);
    if (found) slot.tasks = found.tasks;
  });
}
function saveStreak() { localStorage.setItem(KEY_STREAK, String(currentStreak)); }
function loadStreak() {
  const s = localStorage.getItem(KEY_STREAK);
  currentStreak = s ? parseInt(s) : 0;
}

/* --- TIME-LOCK ---
   Pagi  : aktif jam 00–11
   Siang : aktif jam 12–14
   Sore  : aktif jam 15–17
   Malam : aktif jam 18–23
*/
function isTimeLocked(period) {
  const h = getCurrentHour();
  if (period === 'pagi'  && h >= 12)              return true;
  if (period === 'siang' && (h < 12 || h >= 15))  return true;
  if (period === 'sore'  && (h < 15 || h >= 18))  return true;
  if (period === 'malam' && h < 18)               return true;
  return false;
}

/* --- RESET CENTANG SAJA (task tetap, done jadi false semua) --- */
function resetDoneOnly() {
  schedule.forEach(slot => {
    slot.tasks.forEach(task => { task.done = false; });
  });
  saveSchedule();
}

/* --- RESET TOTAL (task dihapus semua) --- */
function resetAllTasks() {
  schedule.forEach(s => s.tasks = []);
  saveSchedule();
}

/* --- RENDER --- */
function renderAll() {
  schedule.forEach(slot => renderSlot(slot));
  updateProgressBar();
  updateStreakDisplay();
  checkAndUpdateStreak();
}

function renderSlot(slot) {
  const list   = document.getElementById(`list-${slot.period}`);
  const badge  = document.getElementById(`badge-${slot.period}`);
  const card   = document.querySelector(`[data-period="${slot.period}"]`);
  const locked = isTimeLocked(slot.period);

  list.innerHTML = '';

  const total = slot.tasks.length;
  const done  = slot.tasks.filter(t => t.done).length;

  badge.textContent = `${done}/${total}`;
  badge.classList.toggle('all-done', total > 0 && done === total);

  if (total === 0) {
    list.innerHTML = '<li class="empty-msg"><i class="fa-regular fa-calendar-xmark"></i>Belum ada kegiatan.<br/>Yuk tambah!</li>';
  } else {
    slot.tasks.forEach(task => {
      const li = document.createElement('li');
      li.className = `task-item${task.done ? ' done' : ''}`;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = task.done;
      cb.disabled = locked;
      if (locked) cb.title = 'Belum waktunya!';
      cb.addEventListener('change', () => toggleTask(slot.period, task.id));

      const lbl = document.createElement('span');
      lbl.className = 'task-label';
      lbl.textContent = task.text;

      const btn = document.createElement('button');
      btn.className = 'btn-delete';
      btn.title = 'Hapus';
      btn.textContent = '✕';
      btn.addEventListener('click', () => deleteTask(slot.period, task.id));

      li.appendChild(cb);
      li.appendChild(lbl);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  const old = card.querySelector('.time-lock-notice');
  if (old) old.remove();

  if (locked) {
    const unlockHour = { pagi: 0, siang: 12, sore: 15, malam: 18 };
    const jam = String(unlockHour[slot.period]).padStart(2, '0');
    const notice = document.createElement('div');
    notice.className = 'time-lock-notice';
    notice.innerHTML = `<span>Bisa di-checklist mulai jam ${jam}.00</span>`;
    card.insertBefore(notice, card.querySelector('.add-task-form'));
  }
}

function updateProgressBar() {
  const all   = schedule.flatMap(s => s.tasks);
  const total = all.length;
  const done  = all.filter(t => t.done).length;
  const pct   = total === 0 ? 0 : Math.round((done / total) * 100);
  document.getElementById('progress-bar').style.width = pct + '%';
  document.getElementById('progress-text').textContent = `${done} / ${total} selesai`;
}

function updateStreakDisplay() {
  document.getElementById('streak-count').textContent = currentStreak;
}

/* --- STREAK --- */
function checkAndUpdateStreak() {
  const all = schedule.flatMap(s => s.tasks);
  if (all.length > 0 && all.every(t => t.done)) {
    const today          = getTodayString();
    const lastStreakDate = localStorage.getItem(KEY_STREAK_DATE);
    if (lastStreakDate !== today) {
      currentStreak++;
      localStorage.setItem(KEY_STREAK_DATE, today);
      saveStreak();
      updateStreakDisplay();
      showToast('🔥 Streak naik! Semua tugas selesai!', 3000);
    }
  }
}

/* Dipanggil saat hari berganti — cek apakah kemarin streak terjaga atau putus */
function checkStreakBreak() {
  const today          = getTodayString();
  const lastStreakDate = localStorage.getItem(KEY_STREAK_DATE);

  // Belum pernah ada streak sama sekali, skip
  if (!lastStreakDate) return;

  // Hitung selisih hari antara lastStreakDate dan hari ini
  const last    = new Date(lastStreakDate);
  const now     = new Date(today);
  const diffMs  = now - last;
  const diffDay = Math.round(diffMs / (1000 * 60 * 60 * 24));

  // Kalau lebih dari 1 hari sejak streak terakhir → streak putus
  if (diffDay > 1) {
    currentStreak = 0;
    saveStreak();
    updateStreakDisplay();
    showToast('Streak hilang! Yuk semangat lagi hari ini 💪', 3500);
  }
}

/* --- CRUD --- */
function addTask(period) {
  const input = document.getElementById(`input-${period}`);
  const text  = input.value.trim();
  if (!text) { showToast('Ketik dulu kegiatannya!'); input.focus(); return; }

  const slot = schedule.find(s => s.period === period);
  slot.tasks.push({ id: generateId(), text, done: false });
  saveSchedule();
  renderSlot(slot);
  updateProgressBar();
  input.value = '';
  input.focus();
  showToast('Kegiatan ditambahkan!');
}

function toggleTask(period, taskId) {
  if (isTimeLocked(period)) {
    showToast('Belum waktunya buat slot ini!');
    renderAll();
    return;
  }
  const slot = schedule.find(s => s.period === period);
  const task = slot.tasks.find(t => t.id === taskId);
  if (task) {
    task.done = !task.done;
    saveSchedule();
    renderSlot(slot);
    updateProgressBar();
    checkAndUpdateStreak();
  }
}

function deleteTask(period, taskId) {
  const slot = schedule.find(s => s.period === period);
  slot.tasks = slot.tasks.filter(t => t.id !== taskId);
  saveSchedule();
  renderSlot(slot);
  updateProgressBar();
  function showToast(message) {
  const toast = document.getElementById('toast');
  
  // Masukin teks + icon centang Font Awesome yang warnanya ijo segar
  toast.innerHTML = `<i class="fa-solid fa-circle-check" style="color: #2d9d6e; font-size: 1.1rem;"></i> <span>${message}</span>`;
  
  toast.classList.add('show');
  
  // Otomatis ilang setelah 3 detik
  setTimeout(() => {
    toast.classList.remove('show');
  }, 3000);
}
}

/* --- POPUP GANTI HARI ---
   - "Buat Jadwal Baru" : hapus semua task + reset centang
   - "Lanjutkan"        : task tetap, centang di-reset semua ke false
   - suppress checkbox  : HANYA menyembunyikan popup, tidak mempengaruhi logika reset centang
*/
function checkDayChange() {
  const today         = getTodayString();
  const lastDate      = localStorage.getItem(KEY_LAST_DATE);
  const suppressUntil = localStorage.getItem(KEY_SUPPRESS_UNTIL);

  // Selalu update KEY_LAST_DATE ke hari ini
  localStorage.setItem(KEY_LAST_DATE, today);

  // Kalau belum pernah buka sama sekali, skip
  if (!lastDate) return;

  // Kalau hari yang sama, skip
  if (lastDate === today) return;

  // Hari berganti — selalu reset centang dulu (wajib, tidak bisa di-suppress)
  resetDoneOnly();

  // Cek apakah streak putus karena skip sehari
  checkStreakBreak();

  // Cek apakah popup disuppress
  if (suppressUntil && today <= suppressUntil) {
    // Popup disembunyikan, toast muncul setelah render pertama selesai
    setTimeout(() => showToast('Hari baru! Centang jadwal direset otomatis.', 3500), 100);
    return;
  }

  // Tampilkan popup
  document.getElementById('popup-overlay').classList.remove('hidden');
}

document.getElementById('btn-new-day').addEventListener('click', () => {
  // Suppress checkbox — hanya pengaruhi popup, bukan reset
  const suppressed = document.getElementById('suppress-checkbox').checked;
  if (suppressed) {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    localStorage.setItem(KEY_SUPPRESS_UNTIL, d.toLocaleDateString('sv-SE'));
  }
  // Hapus semua task (reset total)
  resetAllTasks();
  renderAll();
  document.getElementById('popup-overlay').classList.add('hidden');
  showToast('Jadwal baru siap! Semangat!', 3000);
});

document.getElementById('btn-keep-old').addEventListener('click', () => {
  // Suppress checkbox — hanya pengaruhi popup, bukan reset
  const suppressed = document.getElementById('suppress-checkbox').checked;
  if (suppressed) {
    const d = new Date();
    d.setDate(d.getDate() + 3);
    localStorage.setItem(KEY_SUPPRESS_UNTIL, d.toLocaleDateString('sv-SE'));
  }
  // Centang sudah di-reset oleh checkDayChange(), tinggal tutup popup
  document.getElementById('popup-overlay').classList.add('hidden');
  showToast('Lanjut jadwal kemarin! Checklist direset.', 3000);
});

/* --- ENTER TO SUBMIT --- */
document.querySelectorAll('.add-task-form input[type="text"]').forEach(inp => {
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') addTask(inp.id.replace('input-', ''));
  });
});

/* --- INIT --- */
function init() {
  initThemeToggle();
  const opt = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
  document.getElementById('today-date').textContent = new Date().toLocaleDateString('id-ID', opt);
  loadStreak();
  loadSchedule();
  // checkDayChange DULU: agar resetDoneOnly() / resetAllTasks() sudah jalan
  // sebelum render pertama — menghindari flash strike yang langsung hilang
  checkDayChange();
  renderAll();
}
init();