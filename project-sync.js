/* Optional local service bridge; file:// and ordinary static hosting stay offline. */
(() => {
  "use strict";
  const P = globalThis.MapProjectProtocol;
  globalThis.createProjectSync = hooks => {
    const clientId = crypto.randomUUID();
    let enabled = false, paused = false, dirty = false, running = false;
    let token = "", serverId = "", revision = 0, base = null, events = null, timer = null;
    let remotePending = false;
    const metadata = () => enabled ? {serverId, baseRevision:revision, dirty:dirty || paused} : null;
    const status = () => hooks.status(paused ? "同步已暂停 · 请先下载当前工程备份" : dirty ? "本地已保存 · 等待同步" : "本地已保存 · 已同步", paused);
    async function request(url, options = {}) {
      const response = await fetch(url, {...options, headers:{"Content-Type":"application/json", Authorization:`Bearer ${token}`, ...options.headers}, signal:AbortSignal.timeout(15000)});
      if (!response.ok) { const error = new Error((await response.json()).error || "服务连接失败"); error.status = response.status; throw error; }
      return response.json();
    }
    async function session() {
      const result = await fetch("/api/session", {signal:AbortSignal.timeout(1800), cache:"no-store"}).then(r=>r.ok?r.json():null);
      if (result?.service !== "webtool-map-editor") return null;
      token = result.token;
      return result;
    }
    function schedule(delay = 250) { clearTimeout(timer); timer = setTimeout(() => { timer = null; void pump(); }, delay); }
    function subscribe() {
      events?.close(); events = new EventSource("/api/events");
      events.onmessage = event => {
        const change = JSON.parse(event.data);
        if (change.serverId !== serverId || change.revision !== revision) { remotePending = true; schedule(); }
      };
      events.onerror = () => { events.close(); events = null; remotePending = true; schedule(2000); };
    }
    async function pause() {
      // Keep the local side independently recoverable; the server retains the other side.
      paused = true; dirty = true;
      await hooks.backup(hooks.capture(), "sync-conflict");
      await hooks.persist(); status();
    }
    async function receive() {
      const sessionInfo = await session();
      if (!sessionInfo) throw new Error("本地服务未连接");
      if (sessionInfo.serverId !== serverId) { await pause(); return; }
      if (!events) subscribe();
      if (sessionInfo.revision === revision && base) { remotePending = false; return; }
      if (sessionInfo.revision < revision) { await pause(); return; }
      const response = await request(`/api/project/changes?since=${revision}`);
      let incoming = base;
      if (response.resync || !base) {
        const full = await request("/api/project");
        incoming = P.decode(full.project); response.revision = full.revision;
      } else for (const change of response.changes) incoming = P.applyDelta(incoming, change.delta);
      if (hooks.busy()) return;
      if (!base) { await pause(); return; }
      const local = hooks.capture(), localDelta = P.makeDelta(base, local), remoteDelta = P.makeDelta(base, incoming);
      if (P.conflicts(localDelta, remoteDelta).length) { await pause(); return; }
      const merged = localDelta ? P.applyDelta(incoming, localDelta) : incoming;
      base = incoming; revision = response.revision; remotePending = false;
      dirty = !!localDelta;
      if (remoteDelta) hooks.apply(merged);
      await hooks.persist(); status();
    }
    async function pump() {
      if (!enabled || paused || running) return;
      if (hooks.busy()) { schedule(250); return; }
      running = true;
      try {
        if (remotePending) await receive();
        if (paused || hooks.busy()) return;
        if (dirty) {
          const saved = hooks.capture(), delta = base ? P.makeDelta(base, saved) : {replace:P.encode(saved)};
          if (delta) {
            const result = await request("/api/project", {method:"PATCH", body:JSON.stringify({baseRevision:revision,clientId,delta})});
            base = saved; revision = result.revision;
          }
          // Edits made while the request was in flight remain pending.
          dirty = !!P.makeDelta(base, hooks.capture());
          await hooks.persist(); status();
        }
      } catch (error) {
        if (error.status === 409) remotePending = true;
        else hooks.status("本地已保存 · 服务未同步", true);
        schedule(2000);
      } finally { running = false; if (!timer && (dirty || remotePending) && !paused) schedule(); }
    }
    return {
      metadata,
      saved() { if (enabled) status(); },
      get pending() { return enabled && (dirty || running || paused); },
      changed() { if (enabled) { dirty = true; schedule(650); } },
      async connect(local, savedMetadata, hadDraft) {
        if (!/^https?:$/.test(location.protocol) || !P) return;
        let info;
        try { info = await session(); } catch { return; }
        if (!info) return;
        enabled = true; serverId = info.serverId; revision = info.revision;
        try {
          const current = await request("/api/project"); revision = current.revision;
          base = current.project ? P.decode(current.project) : null;
          if (base) {
            const needsRecovery = hadDraft && (!savedMetadata || savedMetadata.serverId !== serverId || savedMetadata.dirty);
            if (needsRecovery && P.makeDelta(base, local)) {
              await hooks.backup(local, "before-service-load");
              const useService = confirm("本地草稿与服务工程不同。草稿已另存备份。\n确定：打开服务工程；取消：保留草稿并暂停同步（可先下载备份）。");
              if (!useService) { paused = true; dirty = true; status(); return; }
            }
            hooks.apply(base, true);
          } else dirty = true;
          await hooks.persist(); subscribe(); status(); schedule();
          // Also recover missed events after a service restart or sleep.
          setInterval(() => { if (!paused) { remotePending = true; schedule(); } }, 5000);
        } catch { hooks.status("本地已保存 · 服务未同步", true); remotePending = true; schedule(2000); }
      }
    };
  };
})();
