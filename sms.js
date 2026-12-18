// SMS sending for Ko roti. Pick a provider with SMS_PROVIDER:
//   test     (default) – nothing is sent; messages are only logged so you can try the flow
//   notifylk – Notify.lk  (NOTIFYLK_USER_ID, NOTIFYLK_API_KEY, SMS_SENDER_ID; "NotifyDEMO" works for trials)
//   textlk   – Text.lk    (TEXTLK_API_KEY, SMS_SENDER_ID)
//   twilio   – Twilio     (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM)
const env = (k) => String(process.env[k] || '').trim();

function providerName() {
  return (env('SMS_PROVIDER') || 'test').toLowerCase();
}

function providerStatus() {
  const p = providerName();
  const need = {
    test: [],
    notifylk: ['NOTIFYLK_USER_ID', 'NOTIFYLK_API_KEY', 'SMS_SENDER_ID'],
    textlk: ['TEXTLK_API_KEY', 'SMS_SENDER_ID'],
    twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'],
  }[p];
  if (!need) return { provider: p, ready: false, missing: [], error: `Unknown SMS_PROVIDER "${p}"` };
  const missing = need.filter((k) => !env(k));
  return { provider: p, ready: missing.length === 0, missing, sender: env('SMS_SENDER_ID') || env('TWILIO_FROM') || null };
}

// +94771234567 -> 94771234567
const digits = (phone) => String(phone).replace(/\D/g, '');

async function readJson(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 300) }; }
}

async function send(phone, message) {
  const st = providerStatus();
  if (st.error) return { ok: false, provider: st.provider, detail: st.error };
  if (!st.ready) return { ok: false, provider: st.provider, detail: `Missing settings: ${st.missing.join(', ')}` };
  try {
    if (st.provider === 'test') {
      return { ok: true, provider: 'test', detail: 'Test mode: not actually sent' };
    }
    if (st.provider === 'notifylk') {
      const body = new URLSearchParams({
        user_id: env('NOTIFYLK_USER_ID'), api_key: env('NOTIFYLK_API_KEY'), sender_id: env('SMS_SENDER_ID'),
        to: digits(phone), message,
      });
      const res = await fetch('https://app.notify.lk/api/v1/send', { method: 'POST', body, signal: AbortSignal.timeout(15000) });
      const j = await readJson(res);
      return { ok: res.ok && j.status === 'success', provider: 'notifylk', detail: JSON.stringify(j).slice(0, 300) };
    }
    if (st.provider === 'textlk') {
      const res = await fetch('https://app.text.lk/api/v3/sms/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env('TEXTLK_API_KEY')}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ recipient: digits(phone), sender_id: env('SMS_SENDER_ID'), type: 'plain', message }),
        signal: AbortSignal.timeout(15000),
      });
      const j = await readJson(res);
      return { ok: res.ok && j.status === 'success', provider: 'textlk', detail: (j.message || JSON.stringify(j)).slice(0, 300) };
    }
    if (st.provider === 'twilio') {
      const sid = env('TWILIO_ACCOUNT_SID');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${env('TWILIO_AUTH_TOKEN')}`).toString('base64') },
        body: new URLSearchParams({ To: '+' + digits(phone), From: env('TWILIO_FROM'), Body: message }),
        signal: AbortSignal.timeout(15000),
      });
      const j = await readJson(res);
      return { ok: res.ok, provider: 'twilio', detail: (j.sid || j.message || JSON.stringify(j)).slice(0, 300) };
    }
  } catch (e) {
    return { ok: false, provider: st.provider, detail: 'Network error: ' + e.message };
  }
}

module.exports = { send, providerStatus };
