(() => {
  "use strict";

  const canvas = document.getElementById("map-canvas");
  const ctx = canvas.getContext("2d");
  const P = window.MapProjectProtocol;
  const MAX_TERRAIN_AXIS = P.limits.terrainAxis;
  const MAX_HISTORY = 16;
  const STORAGE_KEY = "topdown-map-editor-v1";
  const $ = (id) => document.getElementById(id);
  const Shapes = window.MapShapes;
  const waterSurface = new WaterSurface();
  const coastTerrain = new CoastTerrain();
  let surfaceHeights = null, surfaceHeightsVersion = "",surfaceCoastKey="",preparedTerrainVersion=-1;
  let waterTerrainFullDirty = true, waterTerrainBounds = null;
  function prepareWaterTerrain(){
    coastTerrain.prepare(state);
    const coastKey=`${coastTerrain.key}:${state.settings.coastTransition??50}:${Boolean(state.settings.coastConstraint)}`;
    const coastChanged=surfaceCoastKey!==coastKey,bounds=waterTerrainFullDirty||coastChanged?null:waterTerrainBounds;
    const base=coastTerrain.displayField(state,terrainVersion,bounds),baseState={...state,heights:base},version=`${terrainVersion}:${coastKey}`;
    const changed=waterSurface.prepare(baseState,version,(x,y)=>sampleHeights(base,x,y),bounds);
    if(changed||surfaceHeightsVersion!==version){
      surfaceHeights=waterSurface.field(baseState,bounds);surfaceHeightsVersion=version;
      waterTerrainFullDirty=false;waterTerrainBounds=null;
    }
    if(coastChanged){terrainRasterDirty=true;terrainRasterFullDirty=true;terrainDirtyBounds=null;contoursDirty=true;}
    surfaceCoastKey=coastKey;preparedTerrainVersion=terrainVersion;
    return surfaceHeights;
  }
  const objectTypeNames = {land:"陆地",region:"区域",water:"水体",road:"道路",building:"建筑",route:"动线",poi:"POI",label:"文字",freehand:"手绘标记"};
  const featureDefaults = {building:{color:"#e4e3dc"},road:{color:"#e5dec9",width:8},water:{color:"#9ebfc9",width:16},freehand:{color:"#b65d51",width:3},land:{color:"#cbd2be"}};

  const ui = {
    name: $("map-name"), width: $("map-width"), height: $("map-height"),
    min: $("elevation-min"), max: $("elevation-max"), contour: $("contour-step"), grid: $("grid-step"),
    brushMode: $("brush-mode"), brushRadius: $("brush-radius"), brushStrength: $("brush-strength"), targetElevation: $("target-elevation"), coastTransition: $("coast-transition"),
    drawName: $("draw-name"), drawColor: $("draw-color"), drawDescription: $("draw-description"), routeStyle: $("route-style"), poiTier: $("poi-tier"),
    selectedName: $("selected-name"), selectedColor: $("selected-color"), selectedDescription: $("selected-description"), selectedStyle: $("selected-style"), selectedTier: $("selected-tier")
  };

  const toolInfo = {
    select: ["选择工具", "Shift 多选，空白处框选；拖动顶点，Alt 点击线段插点，Delete 删除。"],
    pan: ["平移视图", "按住左键拖动画布，也可以随时按住空格临时平移。"],
    elevation: ["海拔笔刷", "按住左键绘制海拔，右侧可切换抬高、降低、铺平和平滑。"],
    region: ["区域工具", "逐点单击绘制区域边界，Enter 或双击闭合。"],
    route: ["动线工具", "逐点单击绘制玩法动线，Enter 或双击完成。"],
    poi: ["POI 工具", "单击地图放置 POI，名称、等级和说明在右侧设置。"],
    label: ["文字工具", "单击地图放置文字标注。"],
    building: ["建筑轮廓", "拖动绘制，单击放置默认尺寸；Shift 等宽高。悬停建筑按钮可选择形状。"],
    road: ["道路工具", "逐点绘制道路，Enter 完成；宽度使用实际米制，可选择平滑曲线。"],
    water: ["水体工具", "河流沿线绘制，湖泊闭合绘制；Enter 完成，Esc 取消。"],
    freehand: ["自由画笔", "按住左键手绘标记，松开完成一笔；可选择颜色、线宽与透明度。"],
    land: ["陆地轮廓", "逐点绘制岸线，Enter 闭合；轮廓外为海洋，可绘制多个岛屿。"],
    erase: ["擦除工具", "点击区域、动线、POI 或文字即可删除。"]
  };

  const mapTheme = {
    workspace: "#ECEDEA",
    paper: "#D9D6C2",
    text: "#252522",
    secondaryText: "#6F706B",
    quietText: "#8D8E88",
    accent: "#657C87",
    selection: "#526A75",
    warm: "#F3EFE7",
    white: "#FAFAF8",
    danger: "#C65E55",
    routeMain: "#8C7865",
    routeBranch: "#657C87",
    ocean: "#aac5ce", land: "#cbd2be", shore: "#6f8f8f", building: "#e4e3dc", buildingEdge: "#929993", roadEdge: "#9b9e8a", waterEdge: "#6e929d"
  };

  let state = freshState();
  let view = { zoom: 1, panX: 0, panY: 0 };
  let activeTool = "select";
  let selectedId = null;
  let selectedIds = new Set();
  let selectedVertex = null;
  let referenceImage = null;
  let referenceSource = null;
  let calibration = null;
  let revision = 0, pendingSave = false, saveTimer = null, databasePromise = null;
  let projectSync = null, localWrites = Promise.resolve(), draftBlocked = false, migratedLegacy = null;
  const draftStore = new DraftStore(database);
  let hoverWorld = null;
  let draft = [];
  let pointer = { down: false, panning: false, painting: false, dragging: false, lastScreen: null, lastWorld: null, changed: false };
  let spaceHeld = false;
  let history = [];
  let historyIndex = -1;
  let rafPending = false;
  const terrainRaster = document.createElement("canvas");
  const terrainRasterCtx = terrainRaster.getContext("2d", { alpha: false });
  let terrainRasterDirty = true;
  let terrainRasterFullDirty = true;
  let terrainDirtyBounds = null;
  let contourCache = [];
  let geometryCache = new WeakMap(), geometryCacheRevision = -1, geometryCacheState = null, landMaskCache = null;
  let contoursDirty = true;
  let terrainRasterFor3D = false;
  let viewMode = "2d", terrainView = null, terrainVersion = 0, surfaceKey = "";
  let meshVersion=-1,meshLandKey="",meshDirtyBounds=null,meshFullDirty=true,annotationKey=-1;
  let lastSurfaceTime=0,surfaceTimer=null;
  const surfaceCanvas = document.createElement("canvas");
  const surfaceContext = surfaceCanvas.getContext("2d");
  const annotationCanvas = document.createElement("canvas");
  const annotationContext = annotationCanvas.getContext("2d");

  function resetProjectView() {
    clearTimeout(surfaceTimer);surfaceTimer=null;
    surfaceKey="";meshVersion=-1;meshLandKey="";meshFullDirty=true;meshDirtyBounds=null;annotationKey=-1;
    geometryCache=new WeakMap();geometryCacheRevision=-1;geometryCacheState=null;landMaskCache=null;
    expandedGroups.clear();lastListClick=null;
    pointer={down:false};hoverWorld=null;
    terrainView?.resetProject();
  }

  function syncTerrainView() {
    prepareWaterTerrain();
    const key = `${revision}:${terrainVersion}`;
    terrainView.interacting=Boolean(pointer.down&&(pointer.painting||pointer.dragging||pointer.vertex));
    const islands=state.objects.filter(o=>o.type==="land");
    const landKey=`${waterSurface.key}:${state.settings.width}:${state.settings.height}:${Boolean(state.settings.coastConstraint)}:${state.settings.coastTransition??50}:`+(state.settings.landMode==="outline"?JSON.stringify(islands.map(o=>o.points)):"full");
    if(meshVersion!==terrainVersion||meshLandKey!==landKey){
      terrainView.update(state,elevationAt,meshFullDirty||meshLandKey!==landKey?null:meshDirtyBounds);
      meshVersion=terrainVersion;meshLandKey=landKey;meshFullDirty=false;meshDirtyBounds=null;
    }
    terrainView.syncBuildings(state,layerEnabled("buildings"),selectedIds);
    const needsSurface=surfaceKey!==key||(pointer.changed&&!pointer.painting),now=performance.now();
    if(needsSurface&&(!pointer.painting||now-lastSurfaceTime>=120)) {
      clearTimeout(surfaceTimer);surfaceTimer=null;
      const ratio=state.settings.width/state.settings.height;
      const width=Math.round(ratio>=1?2048:2048*ratio),height=Math.round(ratio>=1?2048/ratio:2048);
      if(surfaceCanvas.width!==width||surfaceCanvas.height!==height)terrainView.texture.dispose();
      if(surfaceCanvas.width!==width)surfaceCanvas.width=width;
      if(surfaceCanvas.height!==height)surfaceCanvas.height=height;
      renderMap(surfaceContext,surfaceCanvas.width,surfaceCanvas.height,true,true);
      terrainView.texture.generateMipmaps=!pointer.painting;
      terrainView.texture.minFilter=pointer.painting?THREE.LinearFilter:THREE.LinearMipmapLinearFilter;
      terrainView.texture.needsUpdate=true;
      surfaceKey=key;lastSurfaceTime=now;
    }else if(needsSurface&&!surfaceTimer)surfaceTimer=setTimeout(()=>{surfaceTimer=null;if(viewMode==="3d")scheduleRender();},120-(now-lastSurfaceTime));
    if(annotationKey!==revision||(pointer.changed&&(pointer.dragging||pointer.vertex))){
      const width=surfaceCanvas.width,height=surfaceCanvas.height;
      if(annotationCanvas.width!==width||annotationCanvas.height!==height)terrainView.annotationTexture.dispose();
      if(annotationCanvas.width!==width)annotationCanvas.width=width;
      if(annotationCanvas.height!==height)annotationCanvas.height=height;
      annotationContext.setTransform(1,0,0,1,0,0);annotationContext.clearRect(0,0,width,height);
      annotationContext.save();
      const scale=width/state.settings.width;annotationContext.scale(scale,scale);
      drawAnnotations(annotationContext,scale,true);annotationContext.restore();
      terrainView.annotationMesh.visible=state.objects.some(o=>["region","route","label","poi"].includes(o.type)&&visibleObject(o));
      terrainView.annotationTexture.needsUpdate=true;annotationKey=revision;
    }
    let preview=draft.length?[...draft,...(hoverWorld?[hoverWorld]:[])]:[];
    if(pointer.stroke)preview=pointer.stroke;
    if(pointer.building){preview=buildingFromGesture(pointer.startWorld,pointer.currentWorld||pointer.startWorld,pointer.square).points;preview=[...preview,preview[0]];}
    terrainView.setOverlay(preview,hoverWorld,activeTool==="elevation"?Number(ui.brushRadius.value):0,selection().filter(visibleObject));
    terrainView.resize();
  }
  function setViewMode(mode) {
    if(mode===viewMode)return;
    if(pointer.down)return;
    try {
      if(mode==="3d" && !terrainView)terrainView=new TerrainView($("canvas-wrap"),surfaceCanvas,syncTerrainView,annotationCanvas);
      clearTimeout(surfaceTimer);surfaceTimer=null;
      viewMode=mode;
      if(mode==="3d"){syncTerrainView();if(!terrainView.initialized){terrainView.fit();terrainView.initialized=true;}}
      terrainView?.setActive(mode==="3d");
      $("canvas-wrap").classList.toggle("view-3d",mode==="3d");
      $("view-2d").setAttribute("aria-pressed",String(mode==="2d"));
      $("view-3d").setAttribute("aria-pressed",String(mode==="3d"));
      $("zoom-label").textContent=mode==="3d"?"3D":`${Math.round(view.zoom*100)}%`;
      scheduleRender();
    } catch(error) {viewMode="2d";alert(`无法开启 3D 视图：${error.message}`);}
  }
  $("view-2d").addEventListener("click",()=>setViewMode("2d"));
  $("view-3d").addEventListener("click",()=>setViewMode("3d"));

  function terrainSpec(settings) {
    const cellSize = Math.max(1, Math.ceil(Math.max(settings.width, settings.height) / MAX_TERRAIN_AXIS));
    return {
      cellSize,
      width: Math.max(2, Math.ceil(settings.width / cellSize)),
      height: Math.max(2, Math.ceil(settings.height / cellSize))
    };
  }

  function freshState() {
    const settings = { name: "未命名大世界地图", width: 2000, height: 2000, minElevation: -100, maxElevation: 500, contourStep: 50, gridStep: 100, landMode:"full", mapAppearance:true, coastTransition:50,coastConstraint:true };
    const spec = terrainSpec(settings);
    return {
      version: 2,
      settings,
      resolutionX: spec.width,
      resolutionY: spec.height,
      cellSize: spec.cellSize,
      heights: new Float32Array(spec.width * spec.height),
      objects: [], nextId: 1, hasTerrain: false, reference: null, layers: {}, snap: false
    };
  }

  function serializable() {
    P.validateProject(state,false);return P.encode(state,true);
  }

  function restore(data) {
    if (!data || !data.settings) throw new Error("工程文件格式无效");
    const next = freshState();
    next.settings = { ...next.settings, ...data.settings };
    next.settings.coastConstraint=data.settings.coastConstraint??false;
    P.validateSettings(next.settings);
    const spec = terrainSpec(next.settings);
    next.resolutionX = spec.width; next.resolutionY = spec.height; next.cellSize = spec.cellSize;
    let source, oldWidth, oldHeight;
    if (["int16-decimeter-base64","float32-base64"].includes(data.heightEncoding)) {
      oldWidth = Number(data.resolutionX) || spec.width; oldHeight = Number(data.resolutionY) || spec.height;
      source=P.decode({...data,resolutionX:oldWidth,resolutionY:oldHeight}).heights;
    } else if (Array.isArray(data.heights)) {
      source = data.heights;
      oldWidth = Number(data.resolutionX || data.resolution) || 72;
      oldHeight = Number(data.resolutionY || data.resolution) || oldWidth;
    } else throw new Error("工程文件缺少地形高度数据");
    if (!Number.isInteger(oldWidth) || !Number.isInteger(oldHeight) || oldWidth < 2 || oldHeight < 2 || oldWidth>MAX_TERRAIN_AXIS||oldHeight>MAX_TERRAIN_AXIS||source.length !== oldWidth * oldHeight) throw new Error("地形数据尺寸不匹配");
    P.validateHeights(source);
    next.heights = resampleHeights(source, oldWidth, oldHeight, spec.width, spec.height);
    if(data.objects!==undefined&&!Array.isArray(data.objects))throw new Error("对象列表无效");
    next.objects = structuredClone(data.objects || []);
    next.nextId = next.objects.reduce((id,o)=>Math.max(id,(o?.id||0)+1),1);
    next.reference = data.reference || null;
    next.layers = data.layers || {}; next.snap = Boolean(data.snap);
    next.hasTerrain = Boolean(data.hasTerrain || next.heights.some(v => Math.abs(v) > .1));
    P.validateProject(next,false);next.objects.forEach(o=>o.locked=Boolean(o.locked));
    draftBlocked=false;
    resetProjectView();
    state = next;
    invalidateTerrain(true);
    selectedId = null;
    selectedIds.clear(); selectedVertex = null; calibration = null;
    draft = [];
    syncAllUI();
    resetView();
  }

  function resampleHeights(source, oldWidth, oldHeight, newWidth, newHeight) {
    if (oldWidth === newWidth && oldHeight === newHeight && source.length === newWidth * newHeight) return Float32Array.from(source);
    const output = new Float32Array(newWidth * newHeight);
    for (let y = 0; y < newHeight; y++) for (let x = 0; x < newWidth; x++) {
      const ox = Math.min(oldWidth - 1, Math.round(x / Math.max(1, newWidth - 1) * (oldWidth - 1)));
      const oy = Math.min(oldHeight - 1, Math.round(y / Math.max(1, newHeight - 1) * (oldHeight - 1)));
      output[y * newWidth + x] = Number(source[oy * oldWidth + ox]) || 0;
    }
    return output;
  }

  function snapshot() { return { ...state, settings: { ...state.settings }, heights: state.heights, objects: structuredClone(state.objects), reference: state.reference ? {...state.reference} : null, layers: {...state.layers} }; }
  function historySnapshot(){const {heights,...saved}=snapshot();saved.terrain=P.captureTerrain(state,history[historyIndex]?.terrain||draftStore.terrain);return saved;}
  function applyCoastConstraint(){
    const dirty=coastTerrain.constrain(state);
    if(dirty){invalidateTerrain(true);prepareWaterTerrain();}
    return dirty;
  }
  function restoreSnapshot(snap) { const {terrain,...saved}=snap;state = { ...saved,heights:terrain?P.restoreTerrain(terrain,state):snap.heights, settings: {...snap.settings}, objects: structuredClone(snap.objects), reference: snap.reference ? {...snap.reference} : null, layers: {...snap.layers} }; selectedId = null; selectedIds.clear(); selectedVertex = null; calibration = null; draft = []; invalidateTerrain(true); syncAllUI(); }
  function commitHistory() {
    applyCoastConstraint();
    prepareWaterTerrain();
    const snap = historySnapshot();
    history = history.slice(0, historyIndex + 1);
    history.push(snap);
    if (history.length > MAX_HISTORY) history.shift();
    historyIndex = history.length - 1;
    updateHistoryButtons();
    queueSave();
  }
  function undo() { if (historyIndex <= 0) return; historyIndex--; restoreSnapshot(history[historyIndex]); updateHistoryButtons(); queueSave(); }
  function redo() { if (historyIndex >= history.length - 1) return; historyIndex++; restoreSnapshot(history[historyIndex]); updateHistoryButtons(); queueSave(); }
  function updateHistoryButtons() { $("undo-btn").disabled = historyIndex <= 0; $("redo-btn").disabled = historyIndex >= history.length - 1; }

  function saveStatus(message, error = false) { $("save-status").textContent = message; $("save-status").dataset.error = String(error); }
  function database() {
    if (!databasePromise) databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open("topdown-map-editor", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("projects");
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    return databasePromise;
  }
  function queueSave() {
    revision++; pendingSave = true; saveStatus("更改待保存…"); clearTimeout(saveTimer);
    projectSync?.changed();
    saveTimer = setTimeout(persistDraft, 600);
  }
  function writeDraft(saved) {
    const operation = localWrites.catch(()=>{}).then(()=>draftStore.write(saved));
    localWrites = operation; return operation;
  }
  async function persistDraft(silent = false) {
    if(draftBlocked){saveStatus("原草稿未被覆盖 · 请先打开工程或新建",true);return false;}
    if (pointer.down || pointer.changed) { clearTimeout(saveTimer); saveTimer = setTimeout(persistDraft, 250); return false; }
    const version = revision, saved = snapshot();
    saved._serverSync = projectSync?.metadata();
    try {
      await writeDraft(saved);
      if(migratedLegacy!==null){try{if(localStorage.getItem(STORAGE_KEY)===migratedLegacy)localStorage.removeItem(STORAGE_KEY);migratedLegacy=null;}catch(_){}}
      if (version === revision) { pendingSave = false; if (!silent) { saveStatus("本地已保存");projectSync?.saved(); } }
      return true;
    } catch (_) { saveStatus("自动保存失败 · 请下载工程", true);return false; }
  }
  function visibleObject(o) { return !o.hidden&&(o.type==="land" ? state.settings.landMode==="outline" : layerEnabled({region:"regions",route:"routes",poi:"pois",label:"labels",building:"buildings",road:"roads",water:"water",freehand:"freehand"}[o.type])); }
  function showObjectLayer(type) {
    const layer={region:"regions",route:"routes",poi:"pois",label:"labels",building:"buildings",road:"roads",water:"water",freehand:"freehand"}[type];
    if(!layer)return;
    state.layers[layer]=true;
    const input=document.querySelector(`[data-layer="${layer}"]`);if(input)input.checked=true;
  }
  function selection() { return state.objects.filter(o => selectedIds.has(o.id)); }
  function editableSelection() {
    const items=selection(),groups=new Map(),complete=new Map();
    for(const o of state.objects)if(o.groupId){if(!groups.has(o.groupId))groups.set(o.groupId,[]);groups.get(o.groupId).push(o);}
    for(const [id,members]of groups)if(members.every(o=>selectedIds.has(o.id)))complete.set(id,members.every(o=>!o.locked)&&members.some(visibleObject));
    return items.filter(o=>complete.has(o.groupId)?complete.get(o.groupId):!o.locked&&visibleObject(o));
  }
  function groupMembers(o) { return state.objects.filter(p => p.id === o.id || (o.groupId && p.groupId === o.groupId)); }
  function setSelection(ids) { selectedIds = new Set(ids); selectedId = ids[ids.length-1] ?? null; selectedVertex = null; }
  function snapPoint(p) { const n = state.settings.gridStep; return state.snap ? {x:clamp(Math.round(p.x/n)*n,0,state.settings.width),y:clamp(Math.round(p.y/n)*n,0,state.settings.height)} : {...p}; }
  function selectionCenter(items = selection()) { return centroid(items.flatMap(o => o.points)); }
  function translateObjects(items, dx, dy, constrain = true) {
    const points = items.flatMap(o => o.points); if (!points.length) return;
    if (constrain) {
      const xs = points.map(p => p.x), ys = points.map(p => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      // Objects preserved outside a resized boundary can still be moved back into the map.
      dx = clamp(dx, -Math.max(0,minX), Math.max(state.settings.width,maxX)-maxX);
      dy = clamp(dy, -Math.max(0,minY), Math.max(state.settings.height,maxY)-maxY);
    }
    points.forEach(p => {p.x += dx; p.y += dy;});
  }
  let objectClipboard=null,pasteCount=0;
  function copySelection(){const items=selection();if(!items.length)return;objectClipboard=structuredClone(items);pasteCount=0;}
  function pasteSelection(){if(!objectClipboard)return;pasteCount++;insertCopies(objectClipboard,20*pasteCount);}
  function duplicateSelection() {insertCopies(selection(),20);}
  function insertCopies(originals,offset) {
    if (!originals.length) return;
    const groups = new Map(), copies = structuredClone(originals);
    copies.forEach(o => {o.id = state.nextId++; o.name = (o.name||"未命名对象")+" 副本"; o.locked = false; if (o.groupId) {if (!groups.has(o.groupId)) groups.set(o.groupId, crypto.randomUUID()); o.groupId = groups.get(o.groupId);}});
    translateObjects(copies, offset, offset); state.objects.push(...copies); setSelection(copies.map(o=>o.id)); changedObjects();
  }
  function changedObjects() { const oldWaterKey=waterSurface.key,oldCoastKey=surfaceCoastKey;prepareWaterTerrain();if(oldWaterKey!==waterSurface.key||oldCoastKey!==surfaceCoastKey)invalidateTerrain(true);commitHistory();syncCoastUI(); updateSelectionUI(); updateObjectList(); scheduleRender(); }
  function formatWidth(value){return clamp(Number(value)||3,.2,500).toFixed(2);}
  function vertexHit(world) {
    const o = selection().length === 1 ? editableSelection()[0] : null;
    if (!o || !Shapes.canEditVertices(o)) return null;
    const i = o.points.findIndex(p => distance(p,world) < 9 / transformFor().scale);
    return i < 0 ? null : {id:o.id,index:i};
  }
  function insertVertex(world) {
    const o = selection().length === 1 ? editableSelection()[0] : null;
    if (!o || !Shapes.canEditVertices(o)) return false;
    const count = Shapes.isClosed(o) ? o.points.length : o.points.length-1;
    for (let i=0;i<count;i++) {
      const sampled=Shapes.path(o),steps=o.smooth&&["road","water"].includes(o.type)&&o.points.length>=3?12:1;
      const section=sampled.slice(i*steps,i*steps+steps+1);if(Shapes.isClosed(o)&&i===count-1&&!o.smooth)section.push(o.points[0]);
      if (!section.some((p,j)=>j>0&&distanceToSegment(world,section[j-1],p)<12/transformFor().scale)) continue;
      o.points.splice(i+1,0,snapPoint(world)); selectedVertex={id:o.id,index:i+1}; changedObjects(); return true;
    }
    return false;
  }
  function resizeMap() {
    const width = clamp(Number(ui.width.value)||2000,200,10000), height = clamp(Number(ui.height.value)||2000,200,10000);
    const old = state.settings, scale = $("resize-mode").value === "scale";
    if (width === old.width && height === old.height) return;
    if (!scale && (width < old.width || height < old.height) && !confirm("缩小边界会裁去范围外的地形；对象坐标保留，操作可以撤销。继续？")) {syncSettingsUI(); return;}
    const spec = terrainSpec({width,height});
    if (scale) {
      state.heights = resampleHeights(state.heights,state.resolutionX,state.resolutionY,spec.width,spec.height);
      state.objects.forEach(o => {o.points.forEach(p => {p.x *= width/old.width;p.y *= height/old.height;});if(o.width)o.width*=Math.sqrt(width/old.width*height/old.height);});
      if (state.reference) {const r=state.reference;r.x*=width/old.width;r.y*=height/old.height;r.width*=width/old.width;r.height*=height/old.height;}
    } else {
      const heights = new Float32Array(spec.width*spec.height);
      for (let y=0;y<spec.height;y++) for(let x=0;x<spec.width;x++) {
        const wx=(x+.5)*width/spec.width, wy=(y+.5)*height/spec.height;
        if(wx<old.width && wy<old.height) {
          const ox=Math.min(state.resolutionX-1,Math.floor(wx/old.width*state.resolutionX));
          const oy=Math.min(state.resolutionY-1,Math.floor(wy/old.height*state.resolutionY));
          heights[y*spec.width+x]=state.heights[oy*state.resolutionX+ox];
        }
      }
      state.heights=heights;
    }
    state.settings={...old,width,height};state.resolutionX=spec.width;state.resolutionY=spec.height;state.cellSize=spec.cellSize;
    selectedVertex=null;draft=[];invalidateTerrain(true);commitHistory();syncAllUI();resetView();
  }
  function syncReferenceUI() {
    const r=state.reference; $("reference-settings").classList.toggle("hidden",!r);
    if (!r) {referenceSource=null;referenceImage=null;return;}
    $("reference-name").textContent=r.name;$("reference-visible").checked=r.visible;$("reference-locked").checked=r.locked;
    $("reference-opacity").value=r.opacity;$("reference-opacity-out").textContent=`${Math.round(r.opacity*100)}%`;
    $("reference-x").value=Math.round(r.x*100)/100;$("reference-y").value=Math.round(r.y*100)/100;$("reference-width").value=Math.round(r.width*100)/100;
    ["reference-x","reference-y","reference-width"].forEach(id=>$(id).disabled=r.locked);
    if (referenceSource !== r.src) {referenceSource=r.src;referenceImage=null;const img=new Image();img.onload=()=>{if(referenceSource===r.src){referenceImage=img;surfaceKey="";scheduleRender();}};img.onerror=()=>saveStatus("底图无法读取，请重新导入",true);img.src=r.src;}
  }
  function drawReference(target,full) {const r=state.reference;if(!r?.visible || !referenceImage || (full && !$("export-reference").checked))return;target.save();target.globalAlpha=r.opacity;target.drawImage(referenceImage,r.x,r.y,r.width,r.height);target.restore();}
  function calibrationClick(world) {
    const r=state.reference;
    if(!r || world.x<r.x || world.x>r.x+r.width || world.y<r.y || world.y>r.y+r.height) return;
    calibration.push(world);
    if(calibration.length===2){const [a,b]=calibration,actual=Number($("calibration-distance").value),length=distance(a,b);
      if(length<.01 || !Number.isFinite(actual) || actual<=0){calibration=[];saveStatus("请选择不同的两点，并输入有效距离",true);return;}
      const ratio=actual/length;r.x=a.x-(a.x-r.x)*ratio;r.y=a.y-(a.y-r.y)*ratio;r.width*=ratio;r.height*=ratio;
      calibration=null;syncReferenceUI();commitHistory();updateDraftReadout();
    }else $("draft-readout").textContent="标定：请选择第二点 · Esc 取消";
    scheduleRender();
  }

  function resizeCanvasBacking() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(640, Math.round(rect.width * dpr));
    const height = Math.max(480, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; scheduleRender(); }
  }

  function transformFor(width = canvas.width, height = canvas.height, full = false) {
    const pad = full ? Math.min(width,height) * .055 : Math.max(55, width * .055);
    const base = Math.min((width - pad * 2) / state.settings.width, (height - pad * 2) / state.settings.height);
    const zoom = full ? 1 : view.zoom;
    const scale = base * zoom;
    return { scale, ox: (width - state.settings.width * scale) / 2 + (full ? 0 : view.panX), oy: (height - state.settings.height * scale) / 2 + (full ? 0 : view.panY), pad };
  }

  function canvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
  }
  function screenToWorld(point) {
    if(viewMode==="3d")return terrainView.pick(point,canvas.width,canvas.height,activeTool==="select"||activeTool==="erase")||{x:NaN,y:NaN};
    const t = transformFor();
    return { x: (point.x - t.ox) / t.scale, y: (point.y - t.oy) / t.scale };
  }
  function worldToScreen(point, t = transformFor()) { return { x: t.ox + point.x * t.scale, y: t.oy + point.y * t.scale }; }
  function insideWorld(p) { return p.x >= 0 && p.y >= 0 && p.x <= state.settings.width && p.y <= state.settings.height; }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

  function sampleHeights(heights,x, y) {
    const rw = state.resolutionX, rh = state.resolutionY;
    const gx = clamp(x / state.settings.width * (rw - 1), 0, rw - 1);
    const gy = clamp(y / state.settings.height * (rh - 1), 0, rh - 1);
    const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(rw - 1, x0 + 1), y1 = Math.min(rh - 1, y0 + 1);
    const fx = gx - x0, fy = gy - y0;
    const a = heights[y0 * rw + x0], b = heights[y0 * rw + x1], c = heights[y1 * rw + x0], d = heights[y1 * rw + x1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
  function elevationAt(x,y){if(!pointer.painting&&preparedTerrainVersion!==terrainVersion)prepareWaterTerrain();return sampleHeights(surfaceHeights||state.heights,x,y);}

  const elevationStops = [
    [0, [91, 126, 132]],
    [.20, [135, 159, 119]],
    [.43, [169, 184, 132]],
    [.68, [202, 198, 153]],
    [.84, [221, 209, 177]],
    [1, [242, 235, 215]]
  ];
  function elevationColor(value, shade = 0) {
    const range = Math.max(1, state.settings.maxElevation - state.settings.minElevation);
    const n = clamp((value - state.settings.minElevation) / range, 0, 1);
    let a = elevationStops[0], b = elevationStops[elevationStops.length - 1];
    for (let i = 1; i < elevationStops.length; i++) if (n <= elevationStops[i][0]) { a = elevationStops[i - 1]; b = elevationStops[i]; break; }
    const f = (n - a[0]) / Math.max(.0001, b[0] - a[0]);
    const rgb = a[1].map((v, i) => clamp(Math.round(v + (b[1][i] - v) * f + shade), 0, 255));
    return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }

  function elevationRGB(value, shade = 0) {
    const range = Math.max(1, state.settings.maxElevation - state.settings.minElevation);
    const n = clamp((value - state.settings.minElevation) / range, 0, 1);
    let a = elevationStops[0], b = elevationStops[elevationStops.length - 1];
    for (let i = 1; i < elevationStops.length; i++) if (n <= elevationStops[i][0]) { a = elevationStops[i - 1]; b = elevationStops[i]; break; }
    const f = (n - a[0]) / Math.max(.0001, b[0] - a[0]);
    const r = clamp(Math.round(a[1][0] + (b[1][0] - a[1][0]) * f + shade), 0, 255), g = clamp(Math.round(a[1][1] + (b[1][1] - a[1][1]) * f + shade), 0, 255), blue = clamp(Math.round(a[1][2] + (b[1][2] - a[1][2]) * f + shade), 0, 255);
    return (r << 16) | (g << 8) | blue;
  }

  function invalidateTerrain(full = false, bounds = null) {
    if(full||!bounds){waterTerrainFullDirty=true;waterTerrainBounds=null;}
    else if(!waterTerrainFullDirty){
      if(!waterTerrainBounds)waterTerrainBounds={...bounds};
      else{waterTerrainBounds.x0=Math.min(waterTerrainBounds.x0,bounds.x0);waterTerrainBounds.y0=Math.min(waterTerrainBounds.y0,bounds.y0);waterTerrainBounds.x1=Math.max(waterTerrainBounds.x1,bounds.x1);waterTerrainBounds.y1=Math.max(waterTerrainBounds.y1,bounds.y1);}
    }
    if(bounds&&waterSurface.items.length)bounds=waterSurface.expandBounds(bounds,state);
    terrainVersion++;
    if(full||!bounds){meshFullDirty=true;meshDirtyBounds=null;}
    else if(!meshFullDirty){
      const world={x0:bounds.x0*state.settings.width/state.resolutionX,y0:bounds.y0*state.settings.height/state.resolutionY,x1:(bounds.x1+1)*state.settings.width/state.resolutionX,y1:(bounds.y1+1)*state.settings.height/state.resolutionY};
      if(!meshDirtyBounds)meshDirtyBounds=world;
      else{meshDirtyBounds.x0=Math.min(meshDirtyBounds.x0,world.x0);meshDirtyBounds.y0=Math.min(meshDirtyBounds.y0,world.y0);meshDirtyBounds.x1=Math.max(meshDirtyBounds.x1,world.x1);meshDirtyBounds.y1=Math.max(meshDirtyBounds.y1,world.y1);}
    }
    terrainRasterDirty = true;
    contoursDirty = true;
    if (full || !bounds) {terrainRasterFullDirty=true;terrainDirtyBounds=null;}
    else if (!terrainRasterFullDirty && !terrainDirtyBounds) terrainDirtyBounds = { ...bounds };
    else if (!terrainRasterFullDirty) {
      terrainDirtyBounds.x0 = Math.min(terrainDirtyBounds.x0, bounds.x0); terrainDirtyBounds.y0 = Math.min(terrainDirtyBounds.y0, bounds.y0);
      terrainDirtyBounds.x1 = Math.max(terrainDirtyBounds.x1, bounds.x1); terrainDirtyBounds.y1 = Math.max(terrainDirtyBounds.y1, bounds.y1);
    }
  }

  function layerEnabled(name) { const input = document.querySelector(`[data-layer="${name}"]`); return !input || input.checked; }
  function scheduleRender() { if(viewMode==="3d"){terrainView.requestUpdate();return;}if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }
  function render() { if(viewMode==="3d")terrainView.requestUpdate();else renderMap(ctx, canvas.width, canvas.height, false); }

  function renderMap(target, width, height, full, surface = false) {
    prepareWaterTerrain();
    if(geometryCacheState!==state||geometryCacheRevision!==revision||(pointer.changed&&(pointer.dragging||pointer.vertex))){
      geometryCache=new WeakMap();landMaskCache=null;geometryCacheRevision=revision;geometryCacheState=state;
    }
    if(terrainRasterFor3D!==surface){terrainRasterFor3D=surface;terrainRasterDirty=true;terrainRasterFullDirty=true;terrainDirtyBounds=null;}
    const t = surface ? {scale:width/state.settings.width,ox:0,oy:0} : transformFor(width, height, full);
    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.clearRect(0, 0, width, height);
    if (full) { target.fillStyle = mapTheme.workspace; target.fillRect(0, 0, width, height); }
    target.fillStyle = mapTheme.ocean; target.fillRect(t.ox, t.oy, state.settings.width * t.scale, state.settings.height * t.scale);
    target.save();
    target.beginPath(); target.rect(t.ox, t.oy, state.settings.width * t.scale, state.settings.height * t.scale); target.clip();
    target.setTransform(t.scale, 0, 0, t.scale, t.ox, t.oy);
    target.save();
    const islands=state.objects.filter(o=>o.type==="land");
    if(state.settings.landMode==="outline"){
      if(!landMaskCache){
        landMaskCache=new Path2D();
        islands.forEach(o=>{let pts=o.points;const area=pts.reduce((s,p,i)=>{const q=pts[(i+1)%pts.length];return s+p.x*q.y-q.x*p.y;},0);if(area<0)pts=[...pts].reverse();landMaskCache.moveTo(pts[0].x,pts[0].y);pts.slice(1).forEach(p=>landMaskCache.lineTo(p.x,p.y));landMaskCache.closePath();});
      }
      target.clip(landMaskCache);
    }
    target.fillStyle=mapTheme.land;target.fillRect(0,0,state.settings.width,state.settings.height);
    if (layerEnabled("terrain")) {target.save();target.globalAlpha=state.settings.mapAppearance!==false ? .85 : 1;drawTerrain(target, t.scale);target.restore();}
    if (layerEnabled("contours")) {target.save();if(state.settings.mapAppearance!==false)target.globalAlpha=.5;drawContours(target,t.scale);target.restore();}
    if (layerEnabled("grid")) drawGrid(target, t.scale);
    target.restore();
    if(state.settings.landMode==="outline")islands.forEach(o=>drawObject(target,o,t.scale,full));
    if(layerEnabled("water"))state.objects.filter(o=>o.type==="water").forEach(o=>drawObject(target,o,t.scale,full));
    if(layerEnabled("roads"))drawRoads(target,t.scale,full);
    if(layerEnabled("buildings"))state.objects.filter(o=>o.type==="building"&&(!surface||!(o.buildingHeight>0))).forEach(o=>drawObject(target,o,t.scale,full));
    if(layerEnabled("freehand"))state.objects.filter(o=>o.type==="freehand").forEach(o=>drawObject(target,o,t.scale,full));
    drawReference(target, surface ? false : full);
    if(!surface)drawAnnotations(target,t.scale,full);
    if (!full) drawDraftAndCursor(target, t.scale);
    target.restore();
    if(!surface)drawMapFurniture(target, width, height, t, full);
    target.restore();
    $("empty-tip").classList.toggle("hidden", state.hasTerrain || state.objects.length > 0 || Boolean(state.reference));
  }

  function drawAnnotations(target,scale,clean){
    for(const [type,layer] of [["region","regions"],["route","routes"],["label","labels"],["poi","pois"]])
      if(layerEnabled(layer))state.objects.filter(o=>o.type===type).forEach(o=>drawObject(target,o,scale,clean));
  }

  function drawTerrain(target) {
    ensureTerrainRaster();
    target.imageSmoothingEnabled = true;
    target.drawImage(terrainRaster, 0, 0, state.settings.width, state.settings.height);
  }

  function ensureTerrainRaster() {
    const rw = state.resolutionX, rh = state.resolutionY;
    const resized = terrainRaster.width !== rw || terrainRaster.height !== rh;
    if (resized) { terrainRaster.width = rw; terrainRaster.height = rh; terrainDirtyBounds = null; terrainRasterDirty = true;terrainRasterFullDirty=true; }
    if (!terrainRasterDirty) return;
    const heights=prepareWaterTerrain();
    const hillshade = layerEnabled("hillshade"),offset=Math.max(1,Math.round(rw/500));
    const halo=hillshade&&!terrainRasterFor3D?offset:0;
    const b = terrainRasterFullDirty || !terrainDirtyBounds ? { x0: 0, y0: 0, x1: rw - 1, y1: rh - 1 } : terrainDirtyBounds;
    // A changed height also changes shading at neighboring samples outside the brush bounds.
    const x0 = clamp(Math.floor(b.x0)-halo, 0, rw - 1), y0 = clamp(Math.floor(b.y0)-halo, 0, rh - 1), x1 = clamp(Math.ceil(b.x1)+halo, 0, rw - 1), y1 = clamp(Math.ceil(b.y1)+halo, 0, rh - 1);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, image = terrainRasterCtx.createImageData(w, h), pixels = image.data;
    let p = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const index = y * rw + x, elevation = heights[index];
      let shade = 0;
      if (hillshade && !terrainRasterFor3D) {
        const left=heights[y*rw+Math.max(0,x-offset)],right=heights[y*rw+Math.min(rw-1,x+offset)];
        const up=heights[Math.max(0,y-offset)*rw+x],down=heights[Math.min(rh-1,y+offset)*rw+x];
        const gx=(right-left)/(2*offset*state.settings.width/rw),gy=(down-up)/(2*offset*state.settings.height/rh);
        const light=(-gx-(-gy)+.9)/Math.sqrt(gx*gx+gy*gy+1)/Math.sqrt(2.81);
        shade=clamp((light-.537)*105,-60,40);
      }
      const rgb = elevationRGB(elevation, shade); pixels[p++] = (rgb >> 16) & 255; pixels[p++] = (rgb >> 8) & 255; pixels[p++] = rgb & 255; pixels[p++] = 255;
    }
    terrainRasterCtx.putImageData(image, x0, y0); terrainRasterDirty = false;terrainRasterFullDirty=false; terrainDirtyBounds = null;
  }

  function drawContours(target, scale) {
    if (contoursDirty && !pointer.painting) rebuildContourCache();
    target.lineCap = "round";
    for (const contour of contourCache) {
      const major = contour.major;
      target.strokeStyle = major ? "rgba(90,80,65,.20)" : "rgba(90,80,65,.12)"; target.lineWidth = (major ? 1.15 : .72) / scale;
      target.stroke(contour.path);
    }
  }
  function rebuildContourCache() {
    const heights=prepareWaterTerrain();
    const rw = state.resolutionX, rh = state.resolutionY, stride = Math.max(1, Math.ceil(Math.max(rw, rh) / 280));
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < heights.length; i += stride) { const value = heights[i]; if (value < min) min = value; if (value > max) max = value; }
    const step = Math.max(5, state.settings.contourStep), start = Math.ceil(min / step) * step;
    const cw = state.settings.width / Math.max(1, rw - 1), ch = state.settings.height / Math.max(1, rh - 1), cache = [];
    for (let level = start; level <= max; level += step) {
      const segments = [];
      for (let y = 0; y < rh - stride; y += stride) for (let x = 0; x < rw - stride; x += stride) {
        const x2 = Math.min(rw - 1, x + stride), y2 = Math.min(rh - 1, y + stride);
        const a = heights[y * rw + x], b = heights[y * rw + x2], c = heights[y2 * rw + x2], d = heights[y2 * rw + x], pts = [];
        addContourIntersection(pts, x * cw, y * ch, x2 * cw, y * ch, a, b, level); addContourIntersection(pts, x2 * cw, y * ch, x2 * cw, y2 * ch, b, c, level); addContourIntersection(pts, x2 * cw, y2 * ch, x * cw, y2 * ch, c, d, level); addContourIntersection(pts, x * cw, y2 * ch, x * cw, y * ch, d, a, level);
        if (pts.length === 2) segments.push([pts[0].x, pts[0].y, pts[1].x, pts[1].y]); else if (pts.length === 4) { segments.push([pts[0].x, pts[0].y, pts[1].x, pts[1].y]); segments.push([pts[2].x, pts[2].y, pts[3].x, pts[3].y]); }
      }
      const path=new Path2D();for(const segment of segments){path.moveTo(segment[0],segment[1]);path.lineTo(segment[2],segment[3]);}
      cache.push({ major: Math.abs(Math.round(level / step)) % 5 === 0, path });
    }
    contourCache = cache; contoursDirty = false;
  }
  function addContourIntersection(out, x1, y1, x2, y2, h1, h2, level) {
    if ((h1 < level && h2 >= level) || (h2 < level && h1 >= level)) {
      const f = (level - h1) / (h2 - h1); out.push({ x: x1 + (x2 - x1) * f, y: y1 + (y2 - y1) * f });
    }
  }

  function drawGrid(target, scale) {
    const step = Math.max(10, state.settings.gridStep), major = step * 5;
    target.font = `${11 / scale}px "SF Mono","JetBrains Mono",ui-monospace,monospace`; target.textAlign = "left"; target.textBaseline = "top";
    for (let x = 0; x <= state.settings.width; x += step) {
      const isMajor = Math.abs(x % major) < .01; target.beginPath(); target.moveTo(x, 0); target.lineTo(x, state.settings.height); target.strokeStyle = isMajor ? "rgba(70,70,65,.11)" : "rgba(70,70,65,.06)"; target.lineWidth = (isMajor ? .9 : .5) / scale; target.stroke();
      if (isMajor) { target.fillStyle = mapTheme.quietText; target.fillText(String(x).padStart(4, "0"), x + 6 / scale, 7 / scale); }
    }
    for (let y = 0; y <= state.settings.height; y += step) {
      const isMajor = Math.abs(y % major) < .01; target.beginPath(); target.moveTo(0, y); target.lineTo(state.settings.width, y); target.strokeStyle = isMajor ? "rgba(70,70,65,.11)" : "rgba(70,70,65,.06)"; target.lineWidth = (isMajor ? .9 : .5) / scale; target.stroke();
      if (isMajor) { target.save(); target.translate(7 / scale, y + 5 / scale); target.fillStyle = mapTheme.quietText; target.fillText(String(y).padStart(4, "0"), 0, 0); target.restore(); }
    }
  }

  function geometryFor(object){
    let geometry=geometryCache.get(object);
    if(!geometry){
      const points=Shapes.path(object),path=new Path2D();
      if(points.length){path.moveTo(points[0].x,points[0].y);for(let i=1;i<points.length;i++)path.lineTo(points[i].x,points[i].y);if(Shapes.isClosed(object))path.closePath();}
      geometry={path};geometryCache.set(object,geometry);
    }
    return geometry;
  }
  function drawObject(target, object, scale, clean) {
    if(object.hidden)return;
    const selected = selectedIds.has(object.id) && !clean;
    target.save(); target.lineJoin = "round"; target.lineCap = "round";
    if (["building","road","water","freehand","land"].includes(object.type)) {
      const {path}=geometryFor(object),width=object.width||3;
      if(object.type==="land") {target.strokeStyle=selected?mapTheme.selection:mapTheme.shore;target.lineWidth=(selected?3:1.5)/scale;target.stroke(path);}
      else if(object.type==="building") {target.fillStyle=object.color||mapTheme.building;target.fill(path);target.strokeStyle=selected?mapTheme.selection:mapTheme.buildingEdge;target.lineWidth=(selected?2.5:1)/scale;target.stroke(path);}
      else if(object.type==="water"&&object.kind==="lake") {target.fillStyle=object.color||featureDefaults.water.color;target.fill(path);target.strokeStyle=selected?mapTheme.selection:mapTheme.waterEdge;target.lineWidth=(selected?2.5:1)/scale;target.stroke(path);}
      else {
        target.globalAlpha=object.type==="freehand"?(object.opacity??1):1;
        if(object.type!=="freehand"||selected){target.strokeStyle=selected?mapTheme.selection:object.type==="road"?mapTheme.roadEdge:mapTheme.waterEdge;target.lineWidth=width+(selected?4:1.5)/scale;target.stroke(path);}
        target.strokeStyle=object.color||featureDefaults[object.type]?.color||mapTheme.accent;target.lineWidth=width;target.stroke(path);
      }
      if(selected&&selectedIds.size===1){target.globalAlpha=1;const p=centroid(object.points);drawText(target,object.name,p.x,p.y-12/scale,11/scale,mapTheme.text,"center",true,true);}
    } else if (object.type === "region") {
      const {path}=geometryFor(object);target.globalAlpha = selected ? Math.min(1,(object.opacity??.10)+.08) : (object.opacity??.10); target.fillStyle = object.color; target.fill(path); target.globalAlpha = 1; target.strokeStyle = selected ? mapTheme.selection : object.color; target.lineWidth = (selected ? 2.5 : 1.5) / scale; target.setLineDash([9 / scale, 7 / scale]); target.stroke(path); target.setLineDash([]);
      const c = centroid(object.points); drawText(target, object.name, c.x, c.y, 12.5 / scale, mapTheme.text, "center", true, selected);
    } else if (object.type === "route") {
      const {path}=geometryFor(object);
      if (selected) { target.strokeStyle = "rgba(82,106,117,.20)"; target.lineWidth = 12 / scale; target.stroke(path); }
      target.strokeStyle = routeColor(object); target.lineWidth = (object.style === "main" ? 5 : 3.5) / scale; target.setLineDash(object.style === "branch" ? [12 / scale, 8 / scale] : object.style === "risk" ? [3 / scale, 7 / scale] : []); target.stroke(path); target.setLineDash([]); drawArrow(target, object.points, scale, routeColor(object));
      const mid = object.points[Math.floor(object.points.length / 2)]; if (mid) drawText(target, object.name, mid.x, mid.y - 13 / scale, 11.5 / scale, mapTheme.text, "center", true, selected);
    } else if (object.type === "poi") {
      const p = object.points[0], tier = Number(object.tier) || 2, radius = ({1:14,2:10.5,3:5.5}[tier]) / scale;
      target.save(); target.shadowColor = "rgba(0,0,0,.13)"; target.shadowBlur = (selected ? 7 : 4) / scale; target.shadowOffsetY = 1 / scale;
      if (tier === 3) {
        target.translate(p.x, p.y); target.rotate(Math.PI / 4); target.fillStyle = mapTheme.white; target.fillRect(-radius, -radius, radius * 2, radius * 2); target.strokeStyle = "rgba(37,37,34,.24)"; target.lineWidth = 1 / scale; target.strokeRect(-radius, -radius, radius * 2, radius * 2);
      } else {
        target.beginPath(); target.arc(p.x, p.y, radius, 0, Math.PI * 2); target.fillStyle = tier === 1 ? (object.color || "#F8F5ED") : mapTheme.white; target.fill(); target.strokeStyle = "rgba(37,37,34,.14)"; target.lineWidth = 1 / scale; target.stroke();
      }
      target.restore();
      target.beginPath(); target.arc(p.x, p.y, Math.max(2.2 / scale, radius * .28), 0, Math.PI * 2); target.fillStyle = tier === 1 ? mapTheme.text : object.color; target.fill();
      if (selected) { target.beginPath(); target.arc(p.x, p.y, radius + 4.5 / scale, 0, Math.PI * 2); target.strokeStyle = mapTheme.selection; target.lineWidth = 2 / scale; target.stroke(); }
      const showName = tier < 3 || selected || (clean ? $("export-labels").checked : view.zoom >= 1.4);
      if (showName) drawText(target, object.name, p.x + radius + 7 / scale, p.y, 12 / scale, mapTheme.text, "left", true, selected);
    } else if (object.type === "label") {
      const p = object.points[0]; drawText(target, object.name, p.x, p.y, 13 / scale, mapTheme.text, "left", true, selected);
    }
    target.restore();
  }
  function drawRoads(target,scale,clean){
    const roads=state.objects.filter(o=>o.type==="road"&&!o.hidden);target.save();target.lineCap="round";target.lineJoin="round";
    // All borders first, then all road surfaces: crossing paths form a clean junction.
    roads.forEach(o=>{target.strokeStyle=!clean&&selectedIds.has(o.id)?mapTheme.selection:mapTheme.roadEdge;target.lineWidth=(o.width||8)+(!clean&&selectedIds.has(o.id)?4:1.5)/scale;target.stroke(geometryFor(o).path);});
    roads.forEach(o=>{target.strokeStyle=o.color||featureDefaults.road.color;target.lineWidth=o.width||8;target.stroke(geometryFor(o).path);});target.restore();
  }
  function pathPoints(target, points, close) { if (!points.length) return; target.beginPath(); target.moveTo(points[0].x, points[0].y); for (let i = 1; i < points.length; i++) target.lineTo(points[i].x, points[i].y); if (close) target.closePath(); }
  function routeColor(o) { return o.style === "main" ? mapTheme.routeMain : o.style === "risk" ? mapTheme.danger : o.color || mapTheme.routeBranch; }
  function drawArrow(target, points, scale, color) { if (points.length < 2) return; const a = points[points.length - 2], b = points[points.length - 1], angle = Math.atan2(b.y - a.y, b.x - a.x), size = 15 / scale; target.save(); target.translate(b.x, b.y); target.rotate(angle); target.beginPath(); target.moveTo(0, 0); target.lineTo(-size, size * .55); target.lineTo(-size, -size * .55); target.closePath(); target.fillStyle = color; target.fill(); target.restore(); }
  function drawText(target, text, x, y, size, color, align, background = false, selected = false) {
    const label = text || "未命名";
    target.save(); target.font = `500 ${size}px system-ui,-apple-system,"PingFang SC",sans-serif`; target.textAlign = align; target.textBaseline = "middle";
    if (background) {
      const metrics = target.measureText(label), padX = size * .42, padY = size * .24;
      const left = align === "center" ? x - metrics.width / 2 - padX : x - padX;
      const top = y - size / 2 - padY, width = metrics.width + padX * 2, height = size + padY * 2;
      roundedRect(target, left, top, width, height, size * .42); target.fillStyle = "rgba(255,255,255,.84)"; target.fill();
      if (selected) { target.strokeStyle = "rgba(101,124,135,.42)"; target.lineWidth = size * .08; target.stroke(); }
    }
    target.fillStyle = color || mapTheme.text; target.fillText(label, x, y); target.restore();
  }
  function centroid(points) { if (!points.length) return {x:0,y:0}; return { x: points.reduce((s,p)=>s+p.x,0)/points.length, y: points.reduce((s,p)=>s+p.y,0)/points.length }; }

  function drawDraftAndCursor(target, scale) {
    if (activeTool === "select") {
      const objects=selection().filter(visibleObject);
      if(objects.length===1 && !objects[0].locked && Shapes.canEditVertices(objects[0])) objects[0].points.forEach((p,i)=>{
        target.beginPath();target.arc(p.x,p.y,5/scale,0,Math.PI*2);target.fillStyle=selectedVertex?.index===i?mapTheme.accent:mapTheme.white;target.fill();target.strokeStyle=mapTheme.selection;target.lineWidth=1.5/scale;target.stroke();
      });
      if(pointer.marquee){const a=pointer.startWorld,b=hoverWorld||a;target.fillStyle="rgba(101,124,135,.08)";target.strokeStyle=mapTheme.accent;target.lineWidth=1/scale;target.fillRect(a.x,a.y,b.x-a.x,b.y-a.y);target.strokeRect(a.x,a.y,b.x-a.x,b.y-a.y);}
    }
    if(calibration?.length){const a=calibration[0];target.beginPath();target.arc(a.x,a.y,5/scale,0,Math.PI*2);target.fillStyle=mapTheme.accent;target.fill();if(hoverWorld){target.beginPath();target.moveTo(a.x,a.y);target.lineTo(hoverWorld.x,hoverWorld.y);target.strokeStyle=mapTheme.accent;target.lineWidth=2/scale;target.stroke();}}
    if (draft.length) {
      const pts = hoverWorld && insideWorld(hoverWorld) ? [...draft, hoverWorld] : draft;
      if(featureDefaults[activeTool]){target.save();target.globalAlpha=.7;drawObject(target,makeFeature(pts),scale,true);target.restore();}
      pathPoints(target, pts, closedDraft() && draft.length > 2); target.strokeStyle = mapTheme.selection; target.lineWidth = 1 / scale; target.setLineDash([8 / scale, 7 / scale]); target.stroke(); target.setLineDash([]);
      draft.forEach(p => { target.beginPath(); target.arc(p.x, p.y, 4 / scale, 0, Math.PI * 2); target.fillStyle = mapTheme.selection; target.fill(); });
    }
    if(pointer.building){target.save();target.globalAlpha=.8;drawObject(target,buildingFromGesture(pointer.startWorld,pointer.currentWorld||pointer.startWorld,pointer.square),scale,true);target.restore();}
    if(pointer.stroke)drawObject(target,makeFeature(pointer.stroke),scale,true);
    if (activeTool === "elevation" && hoverWorld && insideWorld(hoverWorld)) {
      const radius = Number(ui.brushRadius.value), edgeX = hoverWorld.x + radius;
      target.beginPath(); target.arc(hoverWorld.x, hoverWorld.y, radius, 0, Math.PI * 2); target.fillStyle = "rgba(101,124,135,.08)"; target.fill(); target.strokeStyle = "rgba(82,106,117,.70)"; target.lineWidth = 1.5 / scale; target.stroke();
      target.beginPath(); target.moveTo(hoverWorld.x, hoverWorld.y); target.lineTo(edgeX, hoverWorld.y); target.strokeStyle = "rgba(82,106,117,.62)"; target.lineWidth = 1 / scale; target.setLineDash([5 / scale, 4 / scale]); target.stroke(); target.setLineDash([]);
      target.beginPath(); target.arc(hoverWorld.x, hoverWorld.y, 2.5 / scale, 0, Math.PI * 2); target.fillStyle = mapTheme.selection; target.fill();
      drawText(target, `${radius} m`, hoverWorld.x + radius * .5, hoverWorld.y - 13 / scale, 10.5 / scale, mapTheme.secondaryText, "center", false, false);
    }
  }

  function drawMapFurniture(target, width, height, t, full) {
    const unit = Math.min(width,height) / 1000;
    target.save(); target.shadowColor = "rgba(0,0,0,.05)"; target.shadowBlur = 7 * unit; target.shadowOffsetY = 2 * unit;
    target.fillStyle = "rgba(255,255,255,.84)"; roundedRect(target, t.ox + 14 * unit, t.oy + 14 * unit, 310 * unit, 54 * unit, 7 * unit); target.fill(); target.restore();
    target.fillStyle = mapTheme.text; target.font = `600 ${15 * unit}px system-ui,-apple-system,"PingFang SC",sans-serif`; target.textAlign = "left"; target.fillText(state.settings.name, t.ox + 27 * unit, t.oy + 36 * unit);
    target.fillStyle = mapTheme.quietText; target.font = `500 ${8.5 * unit}px "SF Mono","JetBrains Mono",ui-monospace,monospace`; target.fillText(`${state.settings.width} × ${state.settings.height} m · 俯视图`, t.ox + 27 * unit, t.oy + 55 * unit);
    const nx = t.ox + state.settings.width * t.scale - 48 * unit, ny = t.oy + 46 * unit;
    target.fillStyle = mapTheme.secondaryText; target.textAlign = "center"; target.font = `650 ${14 * unit}px system-ui,-apple-system,sans-serif`; target.fillText("N", nx, ny - 15 * unit); target.beginPath(); target.moveTo(nx, ny); target.lineTo(nx - 7 * unit, ny + 25 * unit); target.lineTo(nx, ny + 20 * unit); target.lineTo(nx + 7 * unit, ny + 25 * unit); target.closePath(); target.fill();
    drawScaleBar(target, width, height, t, unit);
    if (!full) { const zoomText = `${Math.round(view.zoom * 100)}%`; $("zoom-label").textContent = zoomText; const statusZoom = $("status-zoom"); if (statusZoom) statusZoom.textContent = `缩放：${zoomText}`; }
  }

  function drawScaleBar(target, width, height, t, unit) {
    const desiredPx = 170 * unit, metersRaw = desiredPx / t.scale;
    const candidates = [10,20,25,50,100,200,250,500,1000,2000,2500,5000];
    const meters = candidates.reduce((best,v)=>Math.abs(v-metersRaw)<Math.abs(best-metersRaw)?v:best,candidates[0]);
    const px = meters * t.scale, x = 25 * unit, y = height - 37 * unit;
    target.save(); target.fillStyle = "rgba(255,255,255,.82)"; roundedRect(target, x - 10 * unit, y - 20 * unit, px + 20 * unit, 44 * unit, 6 * unit); target.fill(); target.restore();
    target.fillStyle = mapTheme.text; target.fillRect(x, y, px / 2, 5 * unit); target.fillStyle = "#fff"; target.fillRect(x + px / 2, y, px / 2, 5 * unit); target.strokeStyle = "rgba(37,37,34,.35)"; target.lineWidth = 1 * unit; target.strokeRect(x, y, px, 5 * unit);
    target.fillStyle = mapTheme.secondaryText; target.font = `500 ${9 * unit}px "SF Mono","JetBrains Mono",ui-monospace,monospace`; target.textAlign = "left"; target.fillText("0", x, y + 18 * unit); target.textAlign = "right"; target.fillText(`${meters} m`, x + px, y + 18 * unit);
  }

  function roundedRect(target, x, y, width, height, radius) {
    if (typeof target.roundRect === "function") { target.beginPath(); target.roundRect(x, y, width, height, radius); return; }
    const r = Math.min(radius, width / 2, height / 2); target.beginPath(); target.moveTo(x + r, y); target.arcTo(x + width, y, x + width, y + height, r); target.arcTo(x + width, y + height, x, y + height, r); target.arcTo(x, y + height, x, y, r); target.arcTo(x, y, x + width, y, r); target.closePath();
  }

  function setTool(tool) {
    if(pointer.down&&pointer.changed)commitHistory();pointer={down:false};
    const previous=activeTool;
    if(featureDefaults[previous])Object.assign(featureDefaults[previous],{color:ui.drawColor.value,width:Number($("feature-width").value),smooth:$("feature-smooth").checked,opacity:Number($("feature-opacity").value)});
    activeTool = tool; draft = []; selectedId = tool === "select" ? selectedId : null;
    if(tool!=="select"){selectedIds.clear();selectedVertex=null;} calibration=null;
    document.querySelectorAll(".tool").forEach(b => b.classList.toggle("active", b.dataset.tool === tool));
    $("active-tool-name").textContent = toolInfo[tool][0]; $("tool-help").textContent = toolInfo[tool][1]; $("tool-panel-title").textContent = toolInfo[tool][0];
    $("brush-settings").classList.toggle("hidden", tool !== "elevation");
    syncBrushModeUI();
    const drawing = ["region","route","poi","label","building","road","water","freehand","land"].includes(tool); $("draw-settings").classList.toggle("hidden", !drawing); $("generic-tool-settings").classList.toggle("hidden", drawing || tool === "elevation");
    if(featureDefaults[tool]){const pref=featureDefaults[tool];ui.drawColor.value=pref.color;$("feature-width").value=formatWidth(pref.width);$("feature-smooth").checked=pref.smooth!==false;$("feature-opacity").value=pref.opacity??1;if(previous!==tool)ui.drawName.value={building:"建筑",road:"道路",water:"水体",freehand:"手绘标记",land:"陆地"}[tool];}
    $("building-settings").classList.toggle("hidden",tool!=="building");$("water-kind-row").classList.toggle("hidden",tool!=="water");
    $("feature-width-row").classList.toggle("hidden",!["road","freehand"].includes(tool)&&!(tool==="water"&&$("water-kind").value==="river"));
    $("feature-smooth-row").classList.toggle("hidden",!["road","water"].includes(tool));$("feature-opacity-row").classList.toggle("hidden",tool!=="freehand");
    $("route-style-row").classList.toggle("hidden", tool !== "route"); $("poi-tier-row").classList.toggle("hidden", tool !== "poi");
    $("draw-help").textContent = featureDefaults[tool]?toolInfo[tool][1]:["region","route"].includes(tool)?"逐点单击绘制，按 Enter、右键或双击完成；Esc 取消。":"在地图中单击即可放置，之后可用选择工具移动。";
    if (tool !== "select" && tool !== "pan" && tool !== "erase") activateTab("tool-panel");
    canvas.style.cursor = tool === "pan" ? "grab" : tool === "elevation" ? "crosshair" : tool === "erase" ? "not-allowed" : "default";
    updateSelectionUI(); updateObjectList(); updateDraftReadout(); scheduleRender();
  }
  function closedDraft(){return ["land","region"].includes(activeTool)||(activeTool==="building"&&$("building-shape").value==="polygon")||(activeTool==="water"&&$("water-kind").value==="lake");}
  function makeFeature(points){
    const o={id:0,type:activeTool,name:ui.drawName.value.trim()||toolInfo[activeTool][0],color:ui.drawColor.value,description:ui.drawDescription.value.trim(),points:points.map(p=>({...p}))};
    if(["road","water","freehand"].includes(activeTool))o.width=Number(formatWidth($("feature-width").value));
    if(["road","water"].includes(activeTool))o.smooth=$("feature-smooth").checked;
    if(activeTool==="water")o.kind=$("water-kind").value;
    if(activeTool==="freehand")o.opacity=Number($("feature-opacity").value);
    if(activeTool==="building"){o.shape=$("building-shape").value;o.angle=clamp(Number($("building-angle").value)||0,-360,360);o.buildingHeight=clamp(Number($("building-height").value)||0,0,10000);}
    return o;
  }
  function buildingFromGesture(start,end,square=false){
    const o=makeFeature([]),a=snapPoint(start),b=snapPoint(end);let width=Math.abs(b.x-a.x),height=Math.abs(b.y-a.y),x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
    if(distance(start,end)<3/transformFor().scale){width=clamp(Number($("building-width").value)||30,1,2000);height=clamp(Number($("building-depth").value)||20,1,2000);x=a.x-width/2;y=a.y-height/2;}
    if(square){width=height=Math.max(width,height);x=b.x<a.x?a.x-width:a.x;y=b.y<a.y?a.y-height:a.y;}
    o.points=Shapes.shapePoints(o.shape,x,y,Math.max(1,width),Math.max(1,height),o.angle);return o;
  }
  function commitFeature(o){
    o.id=state.nextId++;state.objects.push(o);setSelection([o.id]);
    showObjectLayer(o.type);
    if(o.type==="land"){state.settings.landMode="outline";$("land-mode").value="outline";}
    draft=[];changedObjects();updateDraftReadout();
  }

  function activateTab(id) { document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === id)); document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === id)); }
  function updateDraftReadout() { $("draft-readout").textContent = draft.length ? `正在绘制：${draft.length} 个控制点，Enter 完成` : "无正在绘制的对象"; }

  function applyBrush(world) {
    const radius = Number(ui.brushRadius.value), strength = Number(ui.brushStrength.value), target = Number(ui.targetElevation.value);
    const rw = state.resolutionX, rh = state.resolutionY, mode = ui.brushMode.value, cw = state.settings.width / rw, ch = state.settings.height / rh;
    const cx = world.x / cw, cy = world.y / ch, rx = radius / cw, ry = radius / ch;
    const x0 = Math.max(0, Math.floor(cx-rx)), y0 = Math.max(0, Math.floor(cy-ry)), x1 = Math.min(rw-1, Math.ceil(cx+rx)), y1 = Math.min(rh-1, Math.ceil(cy+ry));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const wx = (x+.5)*cw, wy = (y+.5)*ch, dist = Math.hypot(wx-world.x, wy-world.y); if (dist > radius) continue;
      const falloff = Math.pow(1-dist/radius, 1.5), i = y*rw+x; let value = state.heights[i];
      if (mode === "raise" || mode === "lower") { const direction = mode === "raise" ? 1 : -1; value += direction * strength * .18 * falloff; }
      else if (mode === "flatten") value += (target-value) * Math.min(1,.08 + strength/180) * falloff;
      else { let sum=0,count=0; for(let yy=Math.max(0,y-1);yy<=Math.min(rh-1,y+1);yy++)for(let xx=Math.max(0,x-1);xx<=Math.min(rw-1,x+1);xx++){sum+=state.heights[yy*rw+xx];count++;} value += (sum/count-value)*.28*falloff; }
      state.heights[i] = clamp(value, state.settings.minElevation, state.settings.maxElevation);
    }
    coastTerrain.constrain(state,{x0,y0,x1,y1},false);
    MapProjectProtocol.markHeightBounds(state.heights,{x0,y0,x1,y1},rw,rh);
    invalidateTerrain(false, { x0: x0-1, y0: y0-1, x1: x1+1, y1: y1+1 }); state.hasTerrain = true; pointer.changed = true; scheduleRender();
  }

  function createPointObject(type, world) {
    const object = { id: state.nextId++, type, name: ui.drawName.value.trim() || (type === "poi" ? "未命名 POI" : "文字标注"), color: ui.drawColor.value, description: ui.drawDescription.value.trim(), points: [{x:world.x,y:world.y}] };
    if (type === "poi") object.tier = Number(ui.poiTier.value);
    state.objects.push(object); showObjectLayer(type); setSelection([object.id]); commitHistory(); updateObjectList(); updateSelectionUI(); scheduleRender();
  }
  function finishDraft() {
    const minPoints = closedDraft() ? 3 : 2; if (draft.length < minPoints) return;
    if(featureDefaults[activeTool]){const o=makeFeature(draft);if(o.type==="building"){o.points=Shapes.rotate(o.points,o.angle);o.shape="polygon";}commitFeature(o);return;}
    const object = { id: state.nextId++, type: activeTool, name: ui.drawName.value.trim() || (activeTool === "region" ? "未命名区域" : "未命名动线"), color: ui.drawColor.value, description: ui.drawDescription.value.trim(), points: draft.map(p=>({...p})) };
    if (activeTool === "route") object.style = ui.routeStyle.value;
    state.objects.push(object); showObjectLayer(object.type); setSelection([object.id]); draft=[]; commitHistory(); updateObjectList(); updateSelectionUI(); updateDraftReadout(); scheduleRender();
  }

  function hitTest(world) {
    const scale = transformFor().scale, tolerance = 13 / scale;
    const ordered=["land","water","road","building","freehand","region","route","label","poi"].flatMap(type=>state.objects.filter(o=>o.type===type));
    for (let i=ordered.length-1;i>=0;i--) {
      const o=ordered[i]; if(o.locked || !visibleObject(o))continue;
      if(["building","water","road","freehand","land"].includes(o.type)){
        const pts=Shapes.path(o);if(Shapes.isClosed(o)&&o.type!=="land"&&pointInPolygon(world,pts))return o;
        const tol=o.type==="land"?tolerance:Math.max(6/scale,(o.width||0)/2+3/scale);
        for(let j=1;j<pts.length;j++)if(distanceToSegment(world,pts[j-1],pts[j])<tol)return o;
        if(Shapes.isClosed(o)&&distanceToSegment(world,pts.at(-1),pts[0])<tol)return o;
      }
      if (o.type === "poi" && distance(world,o.points[0]) < 25/scale) return o;
      if (o.type === "label" && distance(world,o.points[0]) < 35/scale) return o;
      if (o.type === "route") for(let p=1;p<o.points.length;p++) if(distanceToSegment(world,o.points[p-1],o.points[p])<tolerance)return o;
      if (o.type === "region" && pointInPolygon(world,o.points)) return o;
    }
    return null;
  }
  function distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y)}
  function distanceToSegment(p,a,b){const dx=b.x-a.x,dy=b.y-a.y,l=dx*dx+dy*dy;if(!l)return distance(p,a);const t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/l,0,1);return Math.hypot(p.x-(a.x+t*dx),p.y-(a.y+t*dy))}
  function pointInPolygon(p, points){let inside=false;for(let i=0,j=points.length-1;i<points.length;j=i++){const a=points[i],b=points[j];if(((a.y>p.y)!==(b.y>p.y))&&(p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x))inside=!inside;}return inside}

  function moveSelected(dx,dy){const items=editableSelection();if(!items.length)return;translateObjects(items,dx,dy);pointer.changed=true;updateSelectionUI(false);scheduleRender()}
  function deleteSelection(){
    if(selectedVertex){const o=editableSelection().find(o=>o.id===selectedVertex.id);if(o && o.points.length>(Shapes.isClosed(o)?3:2)){o.points.splice(selectedVertex.index,1);selectedVertex=null;changedObjects();}return;}
    const ids=new Set(editableSelection().map(o=>o.id));if(!ids.size)return;state.objects=state.objects.filter(o=>!ids.has(o.id));setSelection([]);changedObjects();
  }

  canvas.addEventListener("pointerdown", event => {
    if(event.button===2&&activeTool==="select")return;
    if(event.button===2&&activeTool==="elevation")return;
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(event.pointerId); const screen=canvasPoint(event), world=screenToWorld(screen); pointer={down:true,panning:false,painting:false,dragging:false,lastScreen:screen,lastWorld:world,startWorld:world,changed:false};
    if(viewMode==="3d" && event.button===1){event.preventDefault();pointer.rotating=true;pointer.clientX=event.clientX;pointer.clientY=event.clientY;return;}
    if(viewMode==="3d" && (activeTool==="pan"||spaceHeld) && event.button===0){event.preventDefault();pointer.cameraPan=true;pointer.clientX=event.clientX;pointer.clientY=event.clientY;return;}
    if(event.button===2 && activeTool!=="elevation"){finishDraft();return;}
    if(viewMode==="3d" && !Number.isFinite(world.x))return;
    if (activeTool === "pan" || spaceHeld || event.button === 1) { pointer.panning=true; canvas.style.cursor="grabbing"; return; }
    if(event.button!==0)return;
    if(calibration){calibrationClick(world);return;}
    if(activeTool==="select"){
      if(event.altKey && insertVertex(world))return;
      const vertex=event.shiftKey?null:vertexHit(world);
      if(vertex){selectedVertex=vertex;pointer.vertex=vertex;updateSelectionUI();scheduleRender();return;}
      const hit=hitTest(world);selectedVertex=null;
      if(hit){const members=groupMembers(hit).map(o=>o.id);if(event.shiftKey){const add=!selectedIds.has(hit.id);members.forEach(id=>add?selectedIds.add(id):selectedIds.delete(id));selectedId=[...selectedIds].at(-1)??null;}else if(!selectedIds.has(hit.id))setSelection(members);pointer.dragging=selectedIds.has(hit.id);activateTab("object-panel");}
      else {const r=state.reference;if(r?.visible && !r.locked && !event.shiftKey && world.x>=r.x && world.x<=r.x+r.width && world.y>=r.y && world.y<=r.y+r.height)pointer.reference=true;else{pointer.marquee=true;pointer.previous=event.shiftKey?[...selectedIds]:[];if(!event.shiftKey)setSelection([]);}}
      updateSelectionUI();updateObjectList();if(hit&&selectedIds.has(hit.id))revealObjectInList(hit.id);scheduleRender();return;
    }
    if (!insideWorld(world)) return;
    if (activeTool === "elevation") { pointer.painting=true; state.heights=MapProjectProtocol.forkHeights(state.heights); applyBrush(world); }
    else if(activeTool==="building"&&$("building-shape").value!=="polygon"){pointer.building=true;pointer.currentWorld=world;pointer.square=event.shiftKey;scheduleRender();}
    else if(activeTool==="freehand"){pointer.stroke=[{...world}];scheduleRender();}
    else if (["region","route","road","water","land","building"].includes(activeTool)) { draft.push(snapPoint(world)); updateDraftReadout(); scheduleRender(); }
    else if (activeTool === "poi" || activeTool === "label") createPointObject(activeTool,snapPoint(world));
    else if (activeTool === "select") { const hit=hitTest(world); selectedId=hit?.id??null; pointer.dragging=Boolean(hit); updateSelectionUI(); updateObjectList(); if(hit)activateTab("object-panel"); scheduleRender(); }
    else if (activeTool === "erase") { const hit=hitTest(world); if(hit){setSelection([hit.id]);deleteSelection();} }
  });
  canvas.addEventListener("pointermove", event => {
    if(viewMode==="3d" && pointer.down && (pointer.rotating||pointer.cameraPan)){
      const dx=event.clientX-(pointer.clientX??event.clientX),dy=event.clientY-(pointer.clientY??event.clientY);
      pointer.clientX=event.clientX;pointer.clientY=event.clientY;
      if(pointer.rotating)terrainView.rotate(dx,dy);else terrainView.pan(dx,dy);
      return;
    }
    const screen=canvasPoint(event);
    if(pointer.down&&pointer.panning){view.panX+=screen.x-pointer.lastScreen.x;view.panY+=screen.y-pointer.lastScreen.y;pointer.lastScreen=screen;hoverWorld=null;scheduleRender();return;}
    const world=screenToWorld(screen); hoverWorld=world; const z=elevationAt(world.x,world.y); $("coordinate-readout").textContent=`X ${Math.round(world.x).toString().padStart(4,"0")} m　Y ${Math.round(world.y).toString().padStart(4,"0")} m　Z ${Math.round(z)} m`;
    if(viewMode==="3d"&&!Number.isFinite(world.x)){hoverWorld=null;return;}
    if(pointer.down&&pointer.painting&&(event.buttons&1)&&insideWorld(world)){applyBrush(world)}
    if(pointer.down&&pointer.building){pointer.currentWorld={x:clamp(world.x,0,state.settings.width),y:clamp(world.y,0,state.settings.height)};pointer.square=event.shiftKey;}
    if(pointer.down&&pointer.stroke){const p={x:clamp(world.x,0,state.settings.width),y:clamp(world.y,0,state.settings.height)};if(distance(p,pointer.stroke.at(-1))>=1.5/transformFor().scale)pointer.stroke.push(p);}
    if(pointer.down&&pointer.vertex){const o=state.objects.find(o=>o.id===pointer.vertex.id);const p=snapPoint(world);o.points[pointer.vertex.index]={x:clamp(p.x,0,state.settings.width),y:clamp(p.y,0,state.settings.height)};pointer.changed=true;updateSelectionUI(false);}
    if(pointer.down&&pointer.reference){state.reference.x+=world.x-pointer.lastWorld.x;state.reference.y+=world.y-pointer.lastWorld.y;pointer.lastWorld=world;pointer.changed=true;syncReferenceUI();}
    if(pointer.down&&pointer.dragging){const center=selectionCenter(editableSelection()),next=snapPoint({x:center.x+world.x-pointer.lastWorld.x,y:center.y+world.y-pointer.lastWorld.y});moveSelected(next.x-center.x,next.y-center.y);if(!state.snap || distance(next,center)>.001)pointer.lastWorld=world;}
    scheduleRender();
  });
  function endPointer(event){
    if(event.type!=="pointercancel"){
      if(pointer.building)commitFeature(buildingFromGesture(pointer.startWorld,pointer.currentWorld||pointer.startWorld,pointer.square));
      if(pointer.stroke){let points=Shapes.simplify(pointer.stroke,1.5/transformFor().scale);if(points.length===1)points.push({...points[0]});commitFeature(makeFeature(points));}
    }
    if(pointer.marquee && hoverWorld && distance(pointer.startWorld,hoverWorld)>3/transformFor().scale){const a=pointer.startWorld,b=hoverWorld,ids=new Set(pointer.previous);state.objects.filter(o=>!o.locked&&visibleObject(o)&&o.points.every(p=>p.x>=Math.min(a.x,b.x)&&p.x<=Math.max(a.x,b.x)&&p.y>=Math.min(a.y,b.y)&&p.y<=Math.max(a.y,b.y))).forEach(o=>groupMembers(o).forEach(p=>ids.add(p.id)));setSelection([...ids]);activateTab("object-panel");revealObjectInList(selectedId);}
    if(pointer.changed)commitHistory();pointer={down:false};updateSelectionUI();updateObjectList();canvas.style.cursor=activeTool==="pan"?"grab":activeTool==="elevation"?"crosshair":"default";try{canvas.releasePointerCapture(event.pointerId)}catch(_){}scheduleRender();
  }
  canvas.addEventListener("pointerup",endPointer);canvas.addEventListener("pointercancel",endPointer);
  canvas.addEventListener("pointerleave",()=>{hoverWorld=null;scheduleRender()});
  canvas.addEventListener("dblclick",()=>{if(draft.length){if(draft.length>1&&distance(draft.at(-1),draft.at(-2))<2/transformFor().scale)draft.pop();finishDraft();}});
  const objectMenu=$("object-menu");
  function closeObjectMenu(){objectMenu.hidden=true;}
  function showObjectMenu(event){
    event.preventDefault();updateSelectionUI();
    $("copy-selected").disabled=!selection().length;$("duplicate-selected").disabled=!selection().length;$("paste-selected").disabled=!objectClipboard;
    $("lock-selected").disabled=!selection().length;$("group-selected").disabled=editableSelection().length<2;$("ungroup-selected").disabled=!editableSelection().some(o=>o.groupId);$("delete-selected").disabled=!editableSelection().length;
    objectMenu.hidden=false;objectMenu.style.left="0px";objectMenu.style.top="0px";
    objectMenu.style.left=`${Math.max(8,Math.min(event.clientX,innerWidth-objectMenu.offsetWidth-8))}px`;
    objectMenu.style.top=`${Math.max(8,Math.min(event.clientY,innerHeight-objectMenu.offsetHeight-8))}px`;
    objectMenu.querySelector('button:not(:disabled)')?.focus();
  }
  canvas.addEventListener("contextmenu",e=>{if(activeTool==="select"&&(selection().length||objectClipboard))showObjectMenu(e);else if(activeTool!=="elevation")e.preventDefault();});
  $("object-panel").addEventListener("contextmenu",e=>{if(e.target.closest('input,textarea,select'))return;if(selection().length||objectClipboard)showObjectMenu(e);});
  document.addEventListener("pointerdown",e=>{if(!objectMenu.contains(e.target))closeObjectMenu();});
  objectMenu.addEventListener("click",e=>{if(e.target.closest('button:not(:disabled)')){closeObjectMenu();canvas.focus({preventScroll:true});}});
  objectMenu.addEventListener("keydown",e=>{
    if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeObjectMenu();canvas.focus();}
    if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();const items=[...objectMenu.querySelectorAll('button:not(:disabled)')],i=items.indexOf(document.activeElement);items[(i+(e.key==="ArrowDown"?1:-1)+items.length)%items.length]?.focus();}
  });
  window.addEventListener("resize",closeObjectMenu);window.addEventListener("blur",closeObjectMenu);document.addEventListener("scroll",closeObjectMenu,true);
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    const delta=event.deltaY||event.deltaX;
    if(!delta)return;
    if(activeTool==="elevation"&&(event.shiftKey||event.ctrlKey)){
      const input=event.ctrlKey?ui.brushStrength:ui.brushRadius;
      input.value=String(clamp(Number(input.value)+(delta<0?1:-1)*Number(input.step),Number(input.min),Number(input.max)));
      input.dispatchEvent(new Event("input"));
      return;
    }
    if(viewMode==="3d"){terrainView.dolly(delta<0?.06:-.06);return;}
    const before=screenToWorld(canvasPoint(event));
    const pixels=delta*(event.deltaMode===1?16:event.deltaMode===2?canvas.clientHeight:1);
    view.zoom=clamp(view.zoom*Math.exp(-clamp(pixels,-240,240)*.0012),.45,5);
    const after=worldToScreen(before),cursor=canvasPoint(event);
    view.panX+=cursor.x-after.x;view.panY+=cursor.y-after.y;scheduleRender();
  },{passive:false});

  document.querySelectorAll(".tool").forEach(button=>button.addEventListener("click",()=>setTool(button.dataset.tool)));
  const buildingGroup=document.querySelector(".building-tool-group");
  buildingGroup.addEventListener("pointerleave",()=>buildingGroup.classList.remove("menu-dismissed"));
  buildingGroup.addEventListener("keydown",event=>{if(event.key==="ArrowRight"){event.preventDefault();buildingGroup.classList.add("menu-open");buildingGroup.querySelector("[data-shape]").focus();}if(event.key==="Escape"){buildingGroup.classList.remove("menu-open");buildingGroup.classList.add("menu-dismissed");buildingGroup.querySelector(".tool").focus();}});
  document.querySelectorAll("[data-shape]").forEach(button=>button.addEventListener("click",()=>{
    $("building-shape").value=button.dataset.shape;document.querySelectorAll("[data-shape]").forEach(b=>b.classList.toggle("active",b===button));
    buildingGroup.classList.remove("menu-open");buildingGroup.classList.add("menu-dismissed");setTool("building");
  }));
  $("building-shape").addEventListener("change",()=>{draft=[];document.querySelectorAll("[data-shape]").forEach(b=>b.classList.toggle("active",b.dataset.shape===$("building-shape").value));updateDraftReadout();scheduleRender();});
  $("water-kind").addEventListener("change",()=>{draft=[];$("feature-width-row").classList.toggle("hidden",$("water-kind").value==="lake");updateDraftReadout();scheduleRender();});
  ["building-width","building-depth","building-height","building-angle","feature-width","feature-smooth","feature-opacity"].forEach(id=>$(id).addEventListener("input",scheduleRender));
  $("feature-width").addEventListener("change",()=>{$("feature-width").value=formatWidth($("feature-width").value);scheduleRender();});
  $("draw-land").addEventListener("click",()=>setTool("land"));
  $("land-mode").addEventListener("change",()=>{state.settings.landMode=$("land-mode").value;setSelection([]);changedObjects();});
  $("map-appearance").addEventListener("change",()=>{state.settings.mapAppearance=$("map-appearance").checked;commitHistory();scheduleRender();});
  document.querySelectorAll(".tab").forEach(button=>button.addEventListener("click",()=>activateTab(button.dataset.tab)));
  document.querySelectorAll("[data-layer]").forEach(input=>input.addEventListener("change",()=>{state.layers[input.dataset.layer]=input.checked;if(input.dataset.layer==="hillshade")invalidateTerrain(true);setSelection(selection().filter(visibleObject).map(o=>o.id));changedObjects();}));
  $("zoom-in").addEventListener("click",()=>{if(viewMode==="3d"){terrainView.dolly(.08);return;}view.zoom=clamp(view.zoom*1.2,.45,5);scheduleRender()});
  $("zoom-out").addEventListener("click",()=>{if(viewMode==="3d"){terrainView.dolly(-.08);return;}view.zoom=clamp(view.zoom/1.2,.45,5);scheduleRender()});
  $("fit-btn").addEventListener("click",resetView);
  function resetView(){view={zoom:1,panX:0,panY:0};if(viewMode==="3d"){syncTerrainView();terrainView.fit();}scheduleRender()}
  function focusObjects(items){
    if(!items.length)return;
    if(viewMode==="3d"){syncTerrainView();terrainView.focus(items);return;}
    const xs=[],ys=[];
    for(const o of items){const pad=["road","water","freehand"].includes(o.type)?(o.width||0)/2:0;for(const p of Shapes.path(o)){xs.push(p.x-pad,p.x+pad);ys.push(p.y-pad,p.y+pad);}}
    const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys),base=transformFor().scale/view.zoom;
    view.zoom=clamp(Math.min(canvas.width*.7/Math.max(12,x1-x0),canvas.height*.7/Math.max(12,y1-y0))/base,.45,5);
    view.panX=(state.settings.width/2-(x0+x1)/2)*base*view.zoom;view.panY=(state.settings.height/2-(y0+y1)/2)*base*view.zoom;scheduleRender();
  }

  ui.brushRadius.addEventListener("input",()=>{$("brush-radius-out").textContent=`${ui.brushRadius.value} m`;scheduleRender()});
  ui.brushStrength.addEventListener("input",()=>$("brush-strength-out").textContent=`${ui.brushStrength.value} m`);
  ui.coastTransition.addEventListener("change",()=>{
    const value=Number(ui.coastTransition.value);
    if(!Number.isFinite(value)||value<1||value>1000){ui.coastTransition.value=state.settings.coastTransition??50;return;}
    if(value===(state.settings.coastTransition??50))return;
    state.settings.coastTransition=value;meshLandKey="";meshFullDirty=true;meshDirtyBounds=null;
    commitHistory();scheduleRender();
  });
  $("apply-coast").addEventListener("click",()=>{
    if(state.settings.landMode!=="outline")return;
    const enabled=state.settings.coastConstraint;state.settings.coastConstraint=true;
    const dirty=applyCoastConstraint();
    if(!enabled||dirty)commitHistory();meshLandKey="";syncSettingsUI();updateSelectionUI();scheduleRender();
  });
  function syncCoastUI(){
    $("apply-coast").disabled=state.settings.landMode!=="outline";
    $("apply-coast").textContent=state.settings.coastConstraint?"重新应用海岸约束":"应用海岸约束";
  }
  ui.targetElevation.addEventListener("input",()=>$("target-elevation-out").textContent=`${ui.targetElevation.value} m`);
  function syncBrushModeUI(){
    $("target-elevation-row").classList.toggle("hidden",ui.brushMode.value!=="flatten");
    $("target-elevation-out").textContent=`${ui.targetElevation.value} m`;
  }
  ui.brushMode.addEventListener("change",syncBrushModeUI);

  $("resize-map").addEventListener("click",resizeMap);
  $("snap-grid").addEventListener("change",()=>{state.snap=$("snap-grid").checked;commitHistory();});
  [ui.name,ui.min,ui.max,ui.contour,ui.grid].forEach(input=>input.addEventListener("change",()=>{
    const settings={...state.settings,name:ui.name.value.trim()||"未命名大世界地图",minElevation:clamp(Number(ui.min.value),P.limits.minElevation,0),maxElevation:clamp(Number(ui.max.value)||500,1,P.limits.maxElevation),contourStep:clamp(Number(ui.contour.value)||50,5,500),gridStep:clamp(Number(ui.grid.value)||100,10,1000)};
    try{P.validateSettings(settings);}catch(error){syncSettingsUI();alert(error.message);return;}state.settings=settings;
    ui.targetElevation.min=state.settings.minElevation;ui.targetElevation.max=state.settings.maxElevation;invalidateTerrain(true);syncSettingsUI();commitHistory();scheduleRender();
  }));

  [ui.selectedName,ui.selectedColor,ui.selectedDescription,ui.selectedStyle,ui.selectedTier].forEach(input=>input.addEventListener("change",()=>{const o=state.objects.find(x=>x.id===selectedId);if(!o || o.locked || !visibleObject(o) || selectedIds.size!==1)return;o.name=ui.selectedName.value.trim()||"未命名对象";o.color=ui.selectedColor.value;o.description=ui.selectedDescription.value;o.style=ui.selectedStyle.value;o.tier=Number(ui.selectedTier.value);changedObjects();}));
  $("delete-selected").addEventListener("click",deleteSelection);
  ["selected-width","selected-smooth","selected-opacity"].forEach(id=>$(id).addEventListener("change",()=>{
    const o=editableSelection()[0];if(!o||selection().length!==1)return;
    if(id==="selected-width")o.width=Number(formatWidth($(id).value));
    if(id==="selected-smooth")o.smooth=$(id).checked;
    if(id==="selected-opacity")o.opacity=Number($(id).value);
    changedObjects();
  }));
  ["selected-building-width","selected-building-depth","selected-building-height","selected-building-angle"].forEach(id=>$(id).addEventListener("change",()=>{
    const o=editableSelection()[0];if(!o||selection().length!==1||o.type!=="building")return;
    if(id==="selected-building-height"){o.buildingHeight=clamp(Number($(id).value)||0,0,10000);changedObjects();return;}
    const width=clamp(Number($("selected-building-width").value)||1,1,10000),height=clamp(Number($("selected-building-depth").value)||1,1,10000),angle=clamp(Number($("selected-building-angle").value)||0,-360,360);
    o.points=Shapes.resizeBuilding(o,width,height,angle);o.angle=angle;selectedVertex=null;changedObjects();
  }));
  $("duplicate-selected").addEventListener("click",duplicateSelection);
  $("copy-selected").addEventListener("click",copySelection);
  $("paste-selected").addEventListener("click",pasteSelection);
  $("lock-selected").addEventListener("click",()=>{const items=selection(),locked=items.some(o=>!o.locked);items.forEach(o=>o.locked=locked);selectedVertex=null;changedObjects();});
  $("group-selected").addEventListener("click",()=>{const items=editableSelection();if(items.length<2)return;const id=crypto.randomUUID();items.forEach(o=>o.groupId=id);changedObjects();});
  $("ungroup-selected").addEventListener("click",()=>{editableSelection().forEach(o=>delete o.groupId);changedObjects();});
  [$("position-x"),$("position-y")].forEach(input=>input.addEventListener("change",()=>{
    const items=editableSelection();if(!items.length)return;
    const x=Number($("position-x").value),y=Number($("position-y").value);if(!Number.isFinite(x)||!Number.isFinite(y))return;
    if(selectedVertex){const o=items.find(o=>o.id===selectedVertex.id);if(o)o.points[selectedVertex.index]={x:clamp(x,0,state.settings.width),y:clamp(y,0,state.settings.height)};}
    else {const center=selectionCenter(items);translateObjects(items,x-center.x,y-center.y);}
    changedObjects();
  }));

  function updateSelectionUI(updateFields=true){
    const items=selection(),o=items.find(o=>o.id===selectedId)||items[0];
    $("selection-count").textContent=selectedVertex?`顶点 ${selectedVertex.index+1}`:`${items.length} 个对象${o?.groupId?" · 组合":""}`;
    $("no-selection").classList.toggle("hidden",Boolean(o));$("selection-form").classList.toggle("hidden",!o);
    $("status-selection").textContent=`已选：${items.length>1?items.length+" 个对象":o?.name||"—"}`;if(!o)return;
    $("lock-selected").textContent=items.every(o=>o.locked)?"解锁":"锁定";
    $("group-selected").disabled=editableSelection().length<2;$("ungroup-selected").disabled=!editableSelection().some(o=>o.groupId);
    [ui.selectedName,ui.selectedColor,ui.selectedDescription,ui.selectedStyle,ui.selectedTier].forEach(input=>input.disabled=o.locked||!visibleObject(o)||items.length!==1);
    [$("position-x"),$("position-y"),$("delete-selected")].forEach(input=>input.disabled=!editableSelection().length);
    if(updateFields){ui.selectedName.value=o.name||"";ui.selectedColor.value=o.color||mapTheme.accent;ui.selectedDescription.value=o.description||"";ui.selectedStyle.value=o.style||"branch";ui.selectedTier.value=String(o.tier||2);}
    $("selected-tier-row").classList.toggle("hidden",o.type!=="poi"||items.length!==1);$("selected-style-row").classList.toggle("hidden",o.type!=="route"||items.length!==1);
    $("selected-building").classList.toggle("hidden",o.type!=="building"||items.length!==1);
    $("selected-width-row").classList.toggle("hidden",items.length!==1||!(["road","freehand"].includes(o.type)||(o.type==="water"&&o.kind!=="lake")));
    $("selected-smooth-row").classList.toggle("hidden",items.length!==1||!["road","water"].includes(o.type));
    $("selected-opacity-row").classList.toggle("hidden",items.length!==1||!["freehand","region"].includes(o.type));
    ["selected-building-width","selected-building-depth","selected-building-height","selected-building-angle","selected-width","selected-smooth","selected-opacity"].forEach(id=>$(id).disabled=o.locked||!visibleObject(o)||items.length!==1);
    if(updateFields){$("selected-width").value=formatWidth(o.width);$("selected-smooth").checked=Boolean(o.smooth);$("selected-opacity").value=o.opacity??(o.type==="region"?.1:1);if(o.type==="building"){const dim=Shapes.dimensions(o);$("selected-building-width").value=Math.round(dim.width*100)/100;$("selected-building-depth").value=Math.round(dim.height*100)/100;$("selected-building-angle").value=o.angle||0;$("selected-building-height").value=o.buildingHeight??0;}}
    $("selected-type").textContent=items.length>1?"多选":objectTypeNames[o.type]||"对象";
    const c=selectedVertex?o.points[selectedVertex.index]:selectionCenter(editableSelection().length?editableSelection():items);
    if(c){$("position-x").value=Math.round(c.x*100)/100;$("position-y").value=Math.round(c.y*100)/100;$("selected-position").textContent=`X ${Math.round(c.x)} / Y ${Math.round(c.y)} / Z ${Math.round(elevationAt(c.x,c.y))}`;}
  }
  const objectRows=new Map(),expandedGroups=new Set();
  let lastListClick=null;
  function repeatListClick(event){return lastListClick&&performance.now()-lastListClick.time<700&&Math.hypot(event.clientX-lastListClick.x,event.clientY-lastListClick.y)<6;}
  $("object-panel").addEventListener("dblclick",event=>{
    if(!repeatListClick(event))return;
    event.preventDefault();event.stopPropagation();
    const entry=lastListClick.entry;lastListClick=null;selectListEntry(entry);focusObjects(entry.items);entry.row.focus({preventScroll:true});
  },true);
  $("object-list").addEventListener("wheel",()=>{lastListClick=null;},{passive:true});
  function revealObjectInList(id){
    requestAnimationFrame(()=>{
      const o=state.objects.find(o=>o.id===id);if(!o)return;
      const group=objectRows.get(`group:${o.groupId}`),entry=group&&!expandedGroups.has(o.groupId)?group:objectRows.get(`object:${o.id}`);
      if(!entry?.row.isConnected)return;
      const list=$("object-list"),box=list.getBoundingClientRect(),row=entry.row.getBoundingClientRect();
      if(row.top<box.top)list.scrollTop-=box.top-row.top;else if(row.bottom>box.bottom)list.scrollTop+=row.bottom-box.bottom;
    });
  }
  function listGroupName(items){
    const primary=items.find(o=>/墙体$/.test(o.name||""))||items.find(o=>/甲板$/.test(o.name||""))||items[0];
    return (primary.name||"未命名组合").replace(/(?:墙体|甲板|树冠|桌台|外圈)$/," ").replace(/踏步[一二]$/,"踏步").trim();
  }
  function selectListEntry(entry,add=false){
    const oldTop=entry.row.getBoundingClientRect().top;
    setTool("select");const ids=entry.items.map(o=>o.id);setSelection(add?[...new Set([...selectedIds,...ids])]:ids);
    activateTab("object-panel");updateSelectionUI();updateObjectList();
    $("object-list").scrollTop+=entry.row.getBoundingClientRect().top-oldTop;scheduleRender();
  }
  function makeListEntry(key){
    const row=document.createElement("div"),toggle=document.createElement("button"),swatch=document.createElement("i"),label=document.createElement("div"),name=document.createElement("b"),type=document.createElement("span"),visibility=document.createElement("button"),lock=document.createElement("button");
    const icon=button=>{button.type="button";const img=document.createElement("img");img.alt="";img.width=14;img.height=14;button.appendChild(img);return img;};
    toggle.className="object-toggle";visibility.className="object-visibility object-action";lock.className="object-lock object-action";
    const toggleIcon=icon(toggle),visibilityIcon=icon(visibility),lockIcon=icon(lock);toggleIcon.src="vendor/lucide/chevron-right.svg";
    label.className="object-name";label.append(name,toggle);row.append(swatch,label,type,visibility,lock);row.tabIndex=0;row.setAttribute("role","treeitem");
    const entry={row,toggle,swatch,name,type,visibility,lock,visibilityIcon,lockIcon,items:[],groupId:null,child:false,key:null};
    toggle.addEventListener("click",e=>{e.stopPropagation();if(e.detail>1&&repeatListClick(e))return;if(expandedGroups.has(entry.groupId))expandedGroups.delete(entry.groupId);else expandedGroups.add(entry.groupId);updateObjectList();});
    visibility.addEventListener("click",e=>{e.stopPropagation();if(e.detail>1&&repeatListClick(e))return;const hidden=!entry.items.every(o=>o.hidden);entry.items.forEach(o=>o.hidden=hidden);if(hidden){const ids=new Set(entry.items.map(o=>o.id)),groups=new Set(entry.items.map(o=>o.groupId).filter(Boolean));setSelection(selection().filter(o=>!ids.has(o.id)&&!groups.has(o.groupId)).map(o=>o.id));}changedObjects();});
    lock.addEventListener("click",e=>{e.stopPropagation();if(e.detail>1&&repeatListClick(e))return;const locked=entry.items.some(o=>!o.locked);entry.items.forEach(o=>o.locked=locked);selectedVertex=null;changedObjects();});
    row.addEventListener("click",e=>{if(e.detail>1)return;lastListClick={entry,x:e.clientX,y:e.clientY,time:performance.now()};selectListEntry(entry,e.shiftKey);});
    row.addEventListener("dblclick",e=>{if(e.target.closest("button"))return;focusObjects(entry.items);});
    row.addEventListener("contextmenu",e=>{if(e.target.closest("button"))return;e.preventDefault();e.stopPropagation();if(!entry.items.every(o=>selectedIds.has(o.id)))selectListEntry(entry);showObjectMenu(e);});
    row.addEventListener("keydown",e=>{if(e.target!==row)return;if(e.key==="Enter"||e.key===" "){e.preventDefault();e.stopPropagation();selectListEntry(entry,e.shiftKey);}else if(entry.groupId&&(e.key==="ArrowRight"||e.key==="ArrowLeft")){e.preventDefault();e.stopPropagation();if(e.key==="ArrowRight")expandedGroups.add(entry.groupId);else expandedGroups.delete(entry.groupId);updateObjectList();}});
    objectRows.set(key,entry);return entry;
  }
  function updateObjectList(){
    const list=$("object-list"),groups=new Map(),display=[],keys=new Set(),seen=new Set(),count=`${state.objects.length} 个对象`;
    if($("object-count").textContent!==count)$("object-count").textContent=count;
    list.setAttribute("role","tree");list.setAttribute("aria-label","对象列表");
    for(const o of state.objects){keys.add(`object:${o.id}`);if(o.groupId){if(!groups.has(o.groupId))groups.set(o.groupId,[]);groups.get(o.groupId).push(o);}}
    for(const [id,members]of groups)if(members.length>1)keys.add(`group:${id}`);
    // List hierarchy is derived from group IDs; state.objects remains in its original draw order.
    for(const o of state.objects){const members=groups.get(o.groupId);if(members?.length>1){if(seen.has(o.groupId))continue;seen.add(o.groupId);display.push({key:`group:${o.groupId}`,items:members,groupId:o.groupId,child:false});if(expandedGroups.has(o.groupId))for(const member of members)display.push({key:`object:${member.id}`,items:[member],groupId:null,child:true});}else display.push({key:`object:${o.id}`,items:[o],groupId:null,child:false});}
    for(const [key,entry]of objectRows)if(!keys.has(key)){entry.row.remove();objectRows.delete(key);}
    for(const id of expandedGroups)if((groups.get(id)?.length||0)<2)expandedGroups.delete(id);
    display.forEach((item,index)=>{
      const entry=objectRows.get(item.key)||makeListEntry(item.key),o=item.items[0],title=item.groupId?listGroupName(item.items):o.name||"未命名";
      Object.assign(entry,{items:item.items,groupId:item.groupId,child:item.child});
      const hidden=item.items.every(o=>o.hidden),dim=item.items.every(o=>!visibleObject(o)),locked=item.items.every(o=>o.locked),selected=item.items.some(o=>selectedIds.has(o.id)),expanded=Boolean(item.groupId&&expandedGroups.has(item.groupId));
      const key=JSON.stringify([title,o.color,o.type,item.items.length,item.groupId,item.child,hidden,dim,locked,selected,expanded,item.items.some(o=>o.hidden),item.items.some(o=>o.locked)]);
      if(entry.key!==key){
        entry.key=key;entry.row.className=`object-entry${selected?" selected":""}${locked?" locked":""}${dim?" is-hidden":""}${item.groupId?" object-group":""}${item.child?" object-child":""}`;
        entry.row.dataset.objectId=String(o.id);entry.row.dataset.groupId=item.groupId||"";entry.row.setAttribute("aria-level",item.child?"2":"1");entry.row.setAttribute("aria-selected",String(selected));entry.row.title=title;
        if(item.groupId)entry.row.setAttribute("aria-expanded",String(expanded));else entry.row.removeAttribute("aria-expanded");
        entry.toggle.hidden=!item.groupId;entry.toggle.disabled=!item.groupId;entry.toggle.setAttribute("aria-expanded",String(expanded));entry.toggle.title=`${expanded?"收起":"展开"}组合：${title}`;entry.toggle.setAttribute("aria-label",entry.toggle.title);
        entry.swatch.style.setProperty("--c",o.color||mapTheme.accent);entry.name.textContent=title;entry.type.textContent=item.groupId?String(item.items.length):objectTypeNames[o.type]||"对象";
        entry.visibility.title=`${hidden?"显示":"隐藏"}${item.groupId?"组合":"对象"}：${title}`;entry.visibility.setAttribute("aria-label",entry.visibility.title);entry.visibility.setAttribute("aria-pressed",String(hidden));entry.visibilityIcon.src=`vendor/lucide/${hidden?"eye-off":"eye"}.svg`;
        entry.lock.title=`${locked?"解锁":"锁定"}${item.groupId?"组合":"对象"}：${title}`;entry.lock.setAttribute("aria-label",entry.lock.title);entry.lock.setAttribute("aria-pressed",String(locked));entry.lockIcon.src=`vendor/lucide/${locked?"lock":"lock-open"}.svg`;
      }
      if(list.children[index]!==entry.row)list.insertBefore(entry.row,list.children[index]||null);
    });
    while(list.children.length>display.length)list.lastElementChild.remove();
  }
  function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]))}function escapeAttr(s){return String(s).replace(/["<>]/g,"")}

  function syncSettingsUI(){
    ui.name.value=state.settings.name;ui.width.value=state.settings.width;ui.height.value=state.settings.height;ui.min.value=state.settings.minElevation;ui.max.value=state.settings.maxElevation;ui.contour.value=state.settings.contourStep;ui.grid.value=state.settings.gridStep;
    $("legend-min").textContent=`${state.settings.minElevation}m`;$("legend-max").textContent=`${state.settings.maxElevation}m`;
    ui.coastTransition.value=state.settings.coastTransition??50;
    syncCoastUI();
    $("elevation-gradient").style.backgroundImage=`linear-gradient(90deg, ${elevationStops.map(([position,color])=>`rgb(${color.join(",")}) ${position*100}%`).join(", ")})`;
    const resolution=$("terrain-resolution");if(resolution)resolution.textContent=`${state.resolutionX} × ${state.resolutionY} px · ${state.cellSize} m/格`;
  }
  function syncAllUI(){syncSettingsUI();$("land-mode").value=state.settings.landMode||"full";$("map-appearance").checked=state.settings.mapAppearance!==false;document.querySelectorAll("[data-layer]").forEach(input=>input.checked=state.layers?.[input.dataset.layer]!==false);$("snap-grid").checked=Boolean(state.snap);ui.targetElevation.min=state.settings.minElevation;ui.targetElevation.max=state.settings.maxElevation;syncBrushModeUI();syncReferenceUI();updateObjectList();updateSelectionUI();updateDraftReadout();scheduleRender()}

  $("undo-btn").addEventListener("click",undo);$("redo-btn").addEventListener("click",redo);
  $("new-btn").addEventListener("click",()=>{if(!confirm("新建地图会替换当前内容（可撤销），是否继续？"))return;draftBlocked=false;resetProjectView();state=freshState();invalidateTerrain(true);view={zoom:1,panX:0,panY:0};setSelection([]);calibration=null;draft=[];syncAllUI();commitHistory()});
  $("save-btn").addEventListener("click",()=>{try{downloadBlob(new Blob([JSON.stringify(serializable())],{type:"application/json"}),safeFileName(state.settings.name)+".topdown.json");persistDraft();}catch(error){alert(error.message);}});
  $("load-input").addEventListener("change",event=>{const file=event.target.files[0];event.target.value="";if(!file)return;if(file.size>P.limits.projectBytes){alert("工程文件不能超过 128 MB");return;}const reader=new FileReader();reader.onload=()=>{try{if((state.hasTerrain||state.objects.length||state.reference)&&!confirm("打开工程会替换当前内容（可撤销），继续？"))return;restore(JSON.parse(reader.result));commitHistory();}catch(error){alert(error.message)}};reader.onerror=()=>alert("工程文件读取失败，当前地图未被替换");reader.readAsText(file);});
  $("export-btn").addEventListener("click",()=>{if(state.reference?.visible && $("export-reference").checked && !referenceImage){alert("底图正在载入，请稍后导出");return;}const out=document.createElement("canvas"),long=Number($("export-size").value),ratio=state.settings.width/state.settings.height;out.width=Math.round(ratio>=1?long:long*ratio);out.height=Math.round(ratio>=1?long/ratio:long);renderMap(out.getContext("2d"),out.width,out.height,true);out.toBlob(blob=>{if(blob)downloadBlob(blob,safeFileName(state.settings.name)+"_俯视图.png")},"image/png")});
  $("import-reference").addEventListener("click",event=>{event.stopPropagation();$("reference-input").click();});
  $("reference-input").addEventListener("change",async event=>{
    const file=event.target.files[0];event.target.value="";if(!file)return;
    if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>P.limits.referenceBytes){alert("请选择 20 MB 以内的 PNG、JPEG 或 WebP 图片");return;}
    if(state.reference&&!confirm("替换现有参考底图？此操作可以撤销。"))return;
    try{
      const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});
      const img=new Image();await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=src;});
      const width=state.settings.width,height=width*img.height/img.width;
      const reference={src,name:file.name,x:0,y:0,width,height,opacity:.5,locked:true,visible:true};P.validateReference(reference);state.reference=reference;syncReferenceUI();$("reference-details").open=true;commitHistory();scheduleRender();
    }catch(_){alert("图片无法读取，请换一张图片");}
  });
  ["reference-visible","reference-locked","reference-opacity","reference-x","reference-y","reference-width"].forEach(id=>$(id).addEventListener("change",()=>{
    const r=state.reference;if(!r)return;
    if(["reference-x","reference-y","reference-width"].includes(id)&&r.locked){syncReferenceUI();return;}
    const width=Number($("reference-width").value),x=Number($("reference-x").value),y=Number($("reference-y").value);
    if(!Number.isFinite(width)||width<=0||!Number.isFinite(x)||!Number.isFinite(y)){syncReferenceUI();return;}
    const next={...r,height:r.height*width/r.width,width,x,y,opacity:Number($("reference-opacity").value),visible:$("reference-visible").checked,locked:$("reference-locked").checked};
    try{P.validateReference(next);}catch(error){syncReferenceUI();alert(error.message);return;}state.reference=next;
    calibration=null;syncReferenceUI();commitHistory();scheduleRender();
  }));
  $("reference-opacity").addEventListener("input",()=>$("reference-opacity-out").textContent=`${Math.round(Number($("reference-opacity").value)*100)}%`);
  $("remove-reference").addEventListener("click",()=>{if(!state.reference)return;state.reference=null;calibration=null;syncReferenceUI();commitHistory();scheduleRender();});
  $("calibrate-reference").addEventListener("click",()=>{if(!state.reference)return;setTool("select");state.reference.visible=true;calibration=[];$("draft-readout").textContent="标定：请选择第一点 · Esc 取消";scheduleRender();});
  function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}function safeFileName(name){return(name||"地图").replace(/[\\/:*?"<>|]/g,"_")}

  window.addEventListener("keydown",event=>{
    const editing=/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName),mod=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();
    if(mod&&key==="s"){event.preventDefault();document.activeElement.blur();$("save-btn").click();return;}
    if(editing)return;if(event.code==="Space"){spaceHeld=true;event.preventDefault();return;}
    if(viewMode==="3d"&&!mod&&["w","a","s","d","shift"].includes(key)){event.preventDefault();terrainView.keys.add(key);return;}
    if(mod){
      if(["z","y","d","g","a","c","v"].includes(key))event.preventDefault();
      if(key==="c"){copySelection();closeObjectMenu();return;}if(key==="v"){pasteSelection();closeObjectMenu();return;}
      if(key==="z")event.shiftKey?redo():undo();else if(key==="y")redo();else if(key==="d")duplicateSelection();else if(key==="g")$(event.shiftKey?"ungroup-selected":"group-selected").click();else if(key==="a"){setSelection(state.objects.filter(o=>visibleObject(o)&&!o.locked).map(o=>o.id));updateSelectionUI();updateObjectList();scheduleRender();}return;
    }
    if(event.key==="Enter")finishDraft();else if(event.key==="Escape"){draft=[];calibration=null;selectedVertex=null;pointer.building=false;pointer.stroke=null;buildingGroup.classList.remove("menu-open");updateDraftReadout();scheduleRender();}
    else if(event.key==="Delete"||event.key==="Backspace"){event.preventDefault();deleteSelection();}
  });
  window.addEventListener("keyup",event=>{if(event.code==="Space")spaceHeld=false;terrainView?.keys.delete(event.key.toLowerCase());});window.addEventListener("resize",resizeCanvasBacking);

  window.addEventListener("blur",()=>{spaceHeld=false;terrainView?.keys.clear();});
  document.addEventListener("focusin",event=>{if(/INPUT|TEXTAREA|SELECT/.test(event.target.tagName))terrainView?.keys.clear();});
  window.addEventListener("beforeunload",e=>{if(pendingSave||pointer.changed||projectSync?.pending){e.preventDefault();e.returnValue="";}});
  document.addEventListener("visibilitychange",()=>{if(document.hidden&&pendingSave){clearTimeout(saveTimer);persistDraft();}});
  async function start(){
    const shell=document.querySelector(".app-shell");shell.inert=true;
    let savedMetadata = null, hadDraft = false;
    try{
      const saved=await draftStore.read();
      if(saved){restoreSnapshot(saved);savedMetadata=saved._serverSync;hadDraft=true;saveStatus("已恢复本地工程");if(!draftStore.chunked)queueSave();}
      else {const legacy=localStorage.getItem(STORAGE_KEY);if(legacy){hadDraft=true;restore(JSON.parse(legacy));migratedLegacy=legacy;queueSave();}else saveStatus("新工程");}
    }catch(_){draftBlocked=true;hadDraft=true;saveStatus("本地恢复不可用 · 原草稿未被覆盖",true);}
    projectSync = window.createProjectSync?.({
      capture:snapshot, status:saveStatus,
      recoveryRequired:()=>draftBlocked,
      busy:()=>pointer.down || pointer.changed || draft.length>0 || !!calibration || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName),
      persist:()=>persistDraft(true),
      apply:(saved,initial=false)=>{
        P.validateProject(saved);draftBlocked=false;const ids=[...selectedIds];restoreSnapshot(saved);
        const constrained=applyCoastConstraint();if(constrained)queueSave();
        setSelection(ids.filter(id=>state.objects.some(o=>o.id===id)));syncAllUI();revision++;
        if (!initial) {
          const snap=historySnapshot();history=history.slice(0,historyIndex+1);history.push(snap);if(history.length>MAX_HISTORY)history.shift();
          historyIndex=history.length-1;updateHistoryButtons();
        }else{history=[];historyIndex=-1;history=[historySnapshot()];historyIndex=0;updateHistoryButtons();}
        return Boolean(constrained);
      }
    });
    await projectSync?.connect(snapshot(),savedMetadata,hadDraft);
    syncAllUI();history=[historySnapshot()];historyIndex=0;updateHistoryButtons();setTool("select");shell.inert=false;resizeCanvasBacking();
  }
  start();
})();
