// Talks to one of the original Tesco portals (ERM, HRMS) over its own API. People sign in there
// with the login they already have, and everything shown or saved goes through that server.
// Master CRM keeps no portal passwords, accounts or copies, and never touches their databases.
const { HttpError } = require('./crud');

const TIMEOUT = 60000; // the server may be asleep and need most of a minute to start

// name: as people know it. env: the setting with its address. code: tells the browser that the
// sign-in there has ended. records: where to look when a save was not confirmed.
module.exports = function portal({ name, env, code, records }) {
  const ended = () => Object.assign(new HttpError(403, `Please sign in to ${name}.`), { code });

  // The address with or without a trailing slash or /api.
  function base() {
    const url = String(process.env[env] || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
    if (!/^https?:\/\/[^/]+/.test(url)) throw new HttpError(503, `${name} is not connected to Master CRM yet. Ask the administrator to set ${env} on the server.`);
    return `${url}/api`;
  }

  // `safe` marks a request that can be repeated without saving anything twice, such as a login.
  async function send(path, { method = 'GET', body, token, headers, timeout = TIMEOUT, safe = method === 'GET' } = {}) {
    const url = base() + path;
    let res, json;
    try {
      res = await fetch(url, {
        method, signal: AbortSignal.timeout(timeout), redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      json = await res.json();
    } catch {
      if (res && res.status === 404) throw new HttpError(503, `The ${name} server did not recognise the request. Ask the administrator to check ${env}.`);
      // A write may have been saved although no answer came back, so do not invite a blind repeat.
      throw new HttpError(503, safe ? `The ${name} server is not answering. It may be starting up. Please try again in a minute.` : `The ${name} server did not confirm this. Check ${records} before trying again.`);
    }
    return { status: res.status, json };
  }

  // The answer of a call, or its refusal. Details of server faults stay in our log.
  function answer({ status, json }, method, path) {
    if (status >= 500) { console.error(`[${name}]`, method || 'GET', path.split('?')[0], status); throw new HttpError(502, `${name} could not complete this. Please try again.`); }
    if (status >= 400) throw new HttpError(status, (json && json.message) || `${name} refused this request.`);
    return json;
  }

  return { ended, send, answer };
};
