/* Optional local service bridge; file:// and ordinary static hosting stay offline. */
(() => {
  "use strict";
  const P = globalThis.MapProjectProtocol;
  globalThis.createProjectSync = hooks => {
    const clientId = crypto.randomUUID();
    let enabled = false, paused = false, dirty = false, running = false;
    let token = "", serverId = "", revision = 0, base = null, events = null, timer = null;
    let remotePending = false;
    let ready=false,connecting=false,initialMetadata=null,initialHadDraft=false,retryDelay=2000,poll=null;
    const metadata = () => ready ? {serverId, baseRevision:revision, dirty:dirty || paused} : initialMetadata ? {...initialMetadata,dirty:initialMetadata.dirty||dirty} : null;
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
    function schedule(delay = 250) { clearTimeout(timer); timer = setTimeout(() => { timer = null; void (ready?pump():initialize()); }, delay); }
    async function persist(){if(await hooks.persist()===false){const error=new Error('本地草稿保存失败');error.localSave=true;throw error;}}
    async function initialize(){
      if(connecting||ready)return;
      if(hooks.busy()){schedule(250);return;}
      connecting=true;
      try{
        const info=await session();
        if(!info){if(['localhost','127.0.0.1','[::1]'].includes(location.hostname))schedule(retryDelay);return;}
        enabled=true;
        const current=await request('/api/project');
        if(current.serverId!==info.serverId)throw new Error('服务已重启，正在重新连接');
        const incoming=current.project?P.decode(current.project):null;
        if(incoming)P.validateProject(incoming);
        if(hooks.busy()){schedule(250);return;}
        // Capture after the request: edits made during an outage must not be replaced silently.
        const local=hooks.capture(),needsRecovery=dirty||initialHadDraft&&(!initialMetadata||initialMetadata.serverId!==info.serverId||initialMetadata.dirty);
        serverId=info.serverId;revision=current.revision;base=incoming;ready=true;
        const different=base&&needsRecovery&&(base.resolutionX!==local.resolutionX||base.resolutionY!==local.resolutionY||base.cellSize!==local.cellSize||!!P.makeDelta(base,local));
        if(hooks.recoveryRequired?.()&&!base){paused=true;dirty=true;hooks.status('原草稿无法读取 · 请先打开工程或新建',true);return;}
        if(base&&needsRecovery&&(hooks.recoveryRequired?.()||different)){
          const useService=confirm('当前网页与服务中的工程不同。\n确定：打开服务工程，替换当前网页草稿。\n取消：保留网页草稿并暂停同步。\n需要保留两份时，请先取消并点击“保存”下载。');
          if(!useService){await pause();return;}
        }
        if(base){if(!needsRecovery||different||hooks.recoveryRequired?.())dirty=!!hooks.apply(base,true);else{base=local;dirty=false;}}else dirty=true;
        await persist();subscribe();status();schedule();
      }catch(error){
        hooks.status(error.localSave?'自动保存失败 · 请下载工程':'本地草稿保留 · 服务未同步',true);
        if(ready){remotePending=true;dirty=true;}
        schedule(retryDelay);
      }finally{
        connecting=false;retryDelay=Math.min(10000,retryDelay*2);
        if(ready&&!poll)poll=setInterval(()=>{if(!paused){remotePending=true;schedule();}},5000);
      }
    }
    function subscribe() {
      events?.close(); events = new EventSource("/api/events");
      events.onmessage = event => {
        const change = JSON.parse(event.data);
        if (change.serverId !== serverId || change.revision !== revision) { remotePending = true; schedule(); }
      };
      events.onerror = () => { events.close(); events = null; remotePending = true; schedule(2000); };
    }
    async function pause() {
      paused = true; dirty = true;
      await persist(); status();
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
      if(incoming)P.validateProject(incoming);
      if (hooks.busy()) return;
      if (!base) { await pause(); return; }
      const local = hooks.capture(), localDelta = P.makeDelta(base, local), remoteDelta = P.makeDelta(base, incoming);
      if (P.conflicts(localDelta, remoteDelta).length) { await pause(); return; }
      const merged = localDelta ? P.applyDelta(incoming, localDelta) : incoming;
      P.validateProject(merged);
      base = incoming; revision = response.revision; remotePending = false;
      dirty = !!localDelta;
      if (remoteDelta) hooks.apply(merged);
      await persist(); status();
    }
    async function pump() {
      if (!enabled || !ready || paused || running) return;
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
          await persist(); status();
        }
      } catch (error) {
        if (error.status === 409||error.status===401) remotePending = true;
        else hooks.status(error.localSave?'自动保存失败 · 请下载工程':"本地已保存 · 服务未同步", true);
        dirty=true;
        schedule(2000);
      } finally { running = false; if (!timer && (dirty || remotePending) && !paused) schedule(); }
    }
    return {
      metadata,
      saved() { if (enabled) status(); },
      get pending() { return enabled && (dirty || running || paused); },
      changed() { dirty=true;if(ready&&!paused)schedule(650); },
      async connect(local, savedMetadata, hadDraft) {
        if (!/^https?:$/.test(location.protocol) || !P) return;
        initialMetadata=savedMetadata;initialHadDraft=hadDraft;
        await initialize();
      }
    };
  };
})();
