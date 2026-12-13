(async () => {
  const out = (value) => JSON.stringify(value);
  if (location.origin !== __ORIGIN__) return out({ state: 'pending' });
  const userId = __USER_ID__;
  let user;
  try { user = JSON.parse(localStorage.getItem('user') || 'null'); }
  catch (_) { return out({ state: 'pending' }); }
  if (!user || user.id == null) return out({ state: 'pending' });
  if (String(user.id) !== userId) return out({ state: 'identity_mismatch' });
  if (typeof user.checked_in !== 'boolean' || !Number.isSafeInteger(user.last_login_time)) {
    return out({ state: 'unconfirmed' });
  }
  if (user.last_login_time < __STARTED_AT__) {
    return out({ state: 'pending' });
  }
  // Nothing but an amount leaves this function: the response's token, cookie
  // and any other field stay in the page, and only a same-origin endpoint is
  // asked with the session the browser already owns.
  const get = async (path) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
      const response = await fetch(path, {
        credentials: 'same-origin', headers: { 'New-Api-User': userId },
        signal: abort.signal, redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) return null;
      return await response.json();
    } catch (_) { return null; }
    finally { clearTimeout(timer); }
  };
  const body = await get('/api/user/self');
  if (body?.success !== true) return out({ state: 'pending' });
  if (body.data?.id == null) return out({ state: 'unconfirmed' });
  if (String(body.data.id) !== userId) return out({ state: 'identity_mismatch' });
  if (!Number.isSafeInteger(body.data.last_login_time) ||
      body.data.last_login_time !== user.last_login_time) {
    return out({ state: 'unconfirmed' });
  }
  const checkedIn = typeof body.data.checked_in === 'boolean'
    ? body.data.checked_in : user.checked_in;
  const quota = typeof body.data.quota === 'number' && Number.isFinite(body.data.quota)
    ? Math.trunc(body.data.quota) : null;
  // System rows can leave quota at zero and render the grant in their text.
  // Keep that weaker amount separate from structured quota, and return no row
  // content or other response fields across the page boundary.
  let logQuota = null;
  let logUsd = null;
  let logType = null;
  let logAt = null;
  if (checkedIn) {
    const now = Math.floor(Date.now() / 1000);
    const logs = await get('/api/log/self?type=4&p=1&page_size=100' +
      `&start_timestamp=${__STARTED_AT__}&end_timestamp=${now}`);
    const data = logs?.success === true ? logs.data : null;
    const rows = Array.isArray(data) ? data
      : Array.isArray(data?.items) ? data.items
      : Array.isArray(data?.data) ? data.data : [];
    for (const row of rows) {
      const at = Number(row?.created_at);
      if (!Number.isSafeInteger(at) || at < __STARTED_AT__ || at > now) continue;
      if (row?.user_id != null && String(row.user_id) !== userId) continue;
      // Older panel responses omit type; an explicit different type is never
      // evidence of a system grant, even if its content mentions check-in.
      if (row?.type != null && Number(row.type) !== 4) continue;
      const content = typeof row?.content === 'string' ? row.content : '';
      if (!/签到|\b(?:check|sign)[\s_-]?in\b/i.test(content)) continue;
      const quota = Number.isSafeInteger(row?.quota) && row.quota > 0 ? row.quota : null;
      const rendered = content.match(/[＄$]\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\d.,eE])/);
      const amount = rendered ? Number(rendered[1].replaceAll(',', '')) : NaN;
      const usd = Number.isFinite(amount) && amount > 0 && amount <= Number.MAX_SAFE_INTEGER
        ? amount : null;
      if (quota === null && usd === null) continue;
      // A structured amount outranks text; otherwise keep the first reward in
      // this attempt rather than adding unrelated grants together.
      if (logAt === null || (quota !== null && logQuota === null) ||
          ((quota === null) === (logQuota === null) && at < logAt)) {
        logAt = at;
        logQuota = quota;
        logUsd = usd;
        logType = row?.type == null ? null : 4;
      }
    }
  }
  return out({ state: 'signed_in', user_id: userId,
    last_login_time: user.last_login_time, checked_in: checkedIn,
    quota, log_quota: logQuota, log_usd: logUsd, log_type: logType, log_at: logAt });
})()
