// Shared helpers for the customer pages
(function () {
  const sky = document.createElement('div');
  sky.className = 'sky';
  const colors = ['#e6cf7e', '#c9a73a', '#fbf6e9', '#b99c74', '#ffffff'];
  for (let i = 0; i < 70; i++) {
    const d = document.createElement('i');
    d.style.left = Math.random() * 100 + '%';
    d.style.top = Math.random() * 70 + '%';
    d.style.setProperty('--c', colors[i % colors.length]);
    d.style.setProperty('--d', 2 + Math.random() * 4 + 's');
    d.style.animationDelay = -Math.random() * 4 + 's';
    sky.appendChild(d);
  }
  document.body.prepend(sky);
})();

async function api(url, body, method) {
  const res = await fetch(url, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

function confetti() {
  const colors = ['#e6cf7e', '#c9a73a', '#9a7b0a', '#fbf6e9', '#1b170f', '#b99c74'];
  for (let i = 0; i < 120; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 2 + Math.random() * 2.5 + 's';
    c.style.animationDelay = Math.random() * 0.6 + 's';
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 5500);
  }
}

const BRAND_HEADER = (step) => `
  <div class="logo-badge"><img src="/img/koroti-logo.png" alt="Ko roti" /></div>
  <div class="tag">Drone Show · Spin &amp; Win</div>
  <div class="steps">${[1, 2, 3].map((i) => `<b class="${i <= step ? 'on' : ''}"></b>`).join('')}</div>`;
document.querySelectorAll('header.brand[data-step]').forEach((h) => (h.innerHTML = BRAND_HEADER(Number(h.dataset.step))));
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
