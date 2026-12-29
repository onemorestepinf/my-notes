// 로그인(Firebase Auth), 저장(Firestore), Google Drive를 앱 화면에 이어 주는 파일
(() => {
  const gate = document.createElement('div');
  gate.id = 'gate';
  gate.innerHTML = '<div><h1>내 노트</h1><p id="gMsg" role="status">여는 중</p><button id="gIn" class="main" hidden>Google로 로그인</button> <button id="gOut" class="plain" hidden>다른 계정으로 로그인</button></div>';
  document.body.append(gate);
  const el = id => document.getElementById(id);
  const say = (t, login, out) => { gate.hidden = false; el('gMsg').textContent = t; el('gIn').hidden = !login; el('gOut').hidden = !out; };
  const cfg = window.firebaseConfig || {};
  if (!window.firebase) return void say('필요한 파일을 읽지 못했습니다. lib 폴더까지 모두 올렸는지 확인해 주세요.');
  if (!cfg.apiKey || Object.values(cfg).some(v => /붙여넣기/.test(v))) return void say('config.js에 Firebase 설정 값을 아직 넣지 않았습니다. 안내의 "config.js 고치기"를 해 주세요.');

  firebase.initializeApp(cfg);
  const auth = firebase.auth(), fs = firebase.firestore();
  auth.languageCode = 'ko';
  fs.settings({ ignoreUndefinedProperties: true, merge: true });
  const cached = fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});

  let open; const signedIn = new Promise(r => open = r);
  const AUTH = {
    'auth/unauthorized-domain': '이 주소가 Firebase에 등록되지 않았습니다. Authentication > 설정 > 승인된 도메인에 ' + location.hostname + ' 을(를) 넣어 주세요.',
    'auth/operation-not-allowed': 'Firebase에서 Google 로그인을 아직 켜지 않았습니다. Authentication > 로그인 방법에서 Google을 켜 주세요.',
    'auth/configuration-not-found': 'Firebase에서 Authentication을 아직 시작하지 않았습니다. Google 로그인을 켜 주세요.',
    'auth/popup-blocked': '로그인 창이 막혔습니다. 브라우저에서 이 사이트의 팝업을 허용해 주세요.',
    'auth/network-request-failed': '로그인 서버에 닿지 않습니다. 인터넷이나 회사망에서 막혔는지 확인해 주세요.',
    'auth/popup-closed-by-user': '로그인 창이 닫혔습니다. 다시 눌러 주세요.', 'auth/cancelled-popup-request': '로그인 창이 닫혔습니다. 다시 눌러 주세요.'
  };
  const why = e => AUTH[e?.code] || (/api-key/.test(e?.code || '') ? 'config.js의 apiKey가 맞지 않습니다. 다시 붙여 넣어 주세요.' : '로그인하지 못했습니다. ' + (e?.code || e?.message || ''));
  el('gIn').onclick = async () => { const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' }); try { await auth.signInWithPopup(p); } catch (e) { say(why(e), true); } };
  el('gOut').onclick = () => auth.signOut();
  auth.onAuthStateChanged(async u => {
    if (!u) return say('본인 Google 계정으로 로그인하세요.', true);
    say('노트를 여는 중');
    await cached;
    let ok = true;
    const probe = fs.doc('settings/app').get({ source: 'server' }).catch(e => {
      if (e.code === 'permission-denied') { ok = false; say(`${u.email} 계정은 이 노트를 볼 수 없습니다. 본인 계정이 맞다면 Firestore 규칙에 적은 이메일을 확인해 주세요.`, false, true); }
      if (e.code === 'not-found' || /does not exist/.test(e.message)) { ok = false; say('Firestore 데이터베이스가 아직 없습니다. Firebase 콘솔에서 만들어 주세요.', false, true); }
    });
    await Promise.race([probe, new Promise(r => setTimeout(r, 3000))]);
    if (!ok) return;
    gate.hidden = true; window.appUser = u.email; open();
  });
  window.appSignOut = async () => { await auth.signOut(); try { await fs.terminate(); await fs.clearPersistence(); } catch {} try { localStorage.clear(); } catch {} location.reload(); };

  /* 저장: 인터넷이 없으면 기기에 먼저 적고, 연결되면 저절로 올라간다. */
  const bad = e => { const m = { 'resource-exhausted': 'quota_exceeded', 'permission-denied': 'invalid_argument', 'invalid-argument': 'invalid_argument' }[e.code] || e.code; return { code: m, message: e.message }; };
  const write = p => new Promise((ok, no) => { const t = setTimeout(ok, navigator.onLine ? 5000 : 0); p.then(() => { clearTimeout(t); ok(); }, e => { clearTimeout(t); no(bad(e)); }); });
  const doc = path => { const r = fs.doc(path); return {
    get: () => r.get().catch(e => { throw bad(e); }),
    set: d => write(r.set(d)),
    update: d => write(r.set(d, { merge: true })),
    delete: () => write(r.delete())
  }; };
  const db = { doc, collection: c => ({ onSnapshot: (f, err) => fs.collection(c).onSnapshot(f, e => err && err(bad(e))) }) };

  /* Google Drive: 처음 쓸 때 한 번 허용 창이 뜨고, 약 1시간 동안 쓴다. */
  let tok = '', until = 0;
  async function token() {
    if (tok && Date.now() < until) return tok;
    const p = new firebase.auth.GoogleAuthProvider(); p.addScope('https://www.googleapis.com/auth/drive.readonly'); p.addScope('https://www.googleapis.com/auth/drive.file'); p.setCustomParameters({ login_hint: auth.currentUser.email });
    let r; try { r = await auth.currentUser.reauthenticateWithPopup(p); } catch (e) { throw { message: why(e) }; }
    tok = r.credential.accessToken; until = Date.now() + 50 * 60000; return tok;
  }
  async function api(url, o = {}) {
    const r = await fetch('https://www.googleapis.com/' + url, { ...o, headers: { ...o.headers, Authorization: 'Bearer ' + await token() } });
    if (r.ok) return r;
    if (r.status === 401) tok = '';
    const j = await r.json().catch(() => ({})), m = j.error?.message || r.status;
    throw { status: r.status, message: /has not been used|disabled|accessNotConfigured/i.test(JSON.stringify(j)) ? 'Google Cloud에서 Google Drive API를 켜 주세요. 안내의 "Drive 연결"에 방법이 있습니다.' : r.status === 403 ? 'Drive 읽기를 허용하지 않았습니다. 다시 눌러 권한에 모두 체크해 주세요.' : String(m) };
  }
  const F = 'files(id,name,mimeType,modifiedTime,createdTime),nextPageToken';
  const tools = {
    async search_files(i) {
      const q = i.query.replace(/parentId = ('[^']*')/, '$1 in parents').replace(/\btitle = /, 'name = ') + ' and trashed = false';
      const j = await (await api('drive/v3/files?' + new URLSearchParams({ q, fields: F, pageSize: i.pageSize || 100, orderBy: 'modifiedTime desc', ...(i.pageToken ? { pageToken: i.pageToken } : {}) }))).json();
      return { payload: { files: j.files.map(f => ({ ...f, title: f.name })), nextPageToken: j.nextPageToken || '' } };
    },
    async download_file_content(i) { return { content: [{ type: 'resource', resource: { text: await (await api(`drive/v3/files/${encodeURIComponent(i.fileId)}?alt=media`)).text() } }] }; },
    // 폴더에 쓸 권한이 없으면 '내 드라이브'에 만든다. 이 앱은 자기가 만든 파일만 고칠 수 있다.
    async create_file(i) { try { return await create(i); } catch (e) { if (i.parentId && (e.status === 403 || e.status === 404)) return create({ ...i, parentId: '' }); throw e; } },
    async save_file(i) {
      const q = `name = '${i.title}' and trashed = false and 'me' in owners`, j = await (await api('drive/v3/files?' + new URLSearchParams({ q, fields: 'files(id)', orderBy: 'modifiedTime desc', pageSize: 5 }))).json();
      for (const f of j.files || []) try { return { payload: await (await api(`upload/drive/v3/files/${f.id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': i.contentMimeType + '; charset=UTF-8' }, body: i.textContent })).json() }; } catch (e) { if (e.status !== 403 && e.status !== 404) throw e; }
      return tools.create_file(i);
    }
  };
  async function create(i) {
      const meta = { name: i.title, mimeType: i.contentMimeType, ...(i.parentId ? { parents: [i.parentId] } : {}) }, b = 'b' + Math.random().toString(36).slice(2);
      const r = i.textContent == null ? await api('drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) })
        : await api('upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${i.contentMimeType}; charset=UTF-8\r\n\r\n${i.textContent}\r\n--${b}--` });
      return { payload: await r.json() };
  }
  const caps = {
    db, mcp: { callTool: (s, t, i) => tools[t](i), ready: () => !!tok && Date.now() < until },
    downloads: { save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); } }
  };
  window.claude = { use: async n => { await signedIn; return caps[n] || null; } };
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
