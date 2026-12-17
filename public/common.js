// Shared helpers for the customer pages
(function () {
  const sky = document.createElement('div');
  sky.className = 'sky';
  const colors = ['#ff8a1f', '#ffc933', '#7dd3fc', '#f0abfc', '#ffffff', '#86efac'];
  for (let i = 0; i < 60; i++) {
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
  const colors = ['#ff8a1f', '#ffc933', '#7dd3fc', '#f0abfc', '#86efac', '#fff'];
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
