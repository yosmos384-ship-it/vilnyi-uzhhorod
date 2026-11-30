// v0.16.1 — shader warm-up in small slices, in the exact variant the next frames will use.
//
// Why: three.js builds a shader program the first time a material is drawn in a new render state (render target type,
// shadows, lights, fog, instancing, skinning …). iOS Safari has no KHR_parallel_shader_compile, so every new program
// is compiled and linked synchronously inside that frame — dozens of them at once froze the GT VILNYI drive world for
// 10–20 s right after the car was entered (gfx.js switches to its HDR target + sun shadows = a new variant of every
// material in view), and again for every new kind of tree, person, landmark or car streaming in.
//
//   warmList(renderer, scene, camera, objects, { state, slice, par, cancelled })  → Promise<{ programs, ms, slices }>
//     compiles the materials of `objects` against the lights / fog / environment of `scene`, one object at a time,
//     yielding to the page every `slice` ms. `state()` applies the render state to compile for and returns its restore
//     function (gfx.driveState). With KHR_parallel_shader_compile the programs link in the background and are waited for
//     with isReady(); without it each program's link is forced inside its slice (getUniforms) instead of in a frame.
//   createWatcher(renderer, scene, getCamera, { state, par, enabled }) → { tick(now), pause(on), stats, dispose() }
//     every 350 ms looks for meshes that were never seen before; a new mesh whose material has no program yet gets that
//     material hidden (material.visible — object.visible and layers stay untouched for game code and raycasts), compiled in
//     the background (one slice per frame) and shown again — streamed content pops in a few frames later instead of
//     stalling the frame it appears in.
const OBJ = o => !!(o && (o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material);
const mats = o => (Array.isArray(o.material) ? o.material : [o.material]).filter(Boolean);
const next = () => new Promise(r => setTimeout(r, 0));

export function hasParallel(renderer) {
  try { return !!renderer.getContext().getExtension('KHR_parallel_shader_compile'); } catch { return false; }
}

// a scene stand-in that inherits fog / environment / background from the real scene but lists only its lights, so a
// single-object compile does not walk the whole city graph each time
function lightsScene(scene) {
  const L = []; scene.traverseVisible(o => { if (o.isLight) L.push(o); });
  const s = Object.create(scene); s.traverseVisible = cb => { for (const l of L) cb(l); }; s.traverse = s.traverseVisible;
  return s;
}
const one = o => ({ traverse(cb) { cb(o); }, traverseVisible() {}, isScene: false });
function compiled(renderer, m) { try { const p = renderer.properties.get(m); return !!(p && p.programs && p.programs.size); } catch { return true; } }

function compileOne(renderer, cam, ls, o, par, waitList) {
  const P = renderer.info.programs, n0 = P ? P.length : 0;
  try { renderer.compile(one(o), cam, ls); } catch { return 0; }
  const n = P ? P.length - n0 : 0;
  for (const m of mats(o)) {
    let prog = null; try { prog = renderer.properties.get(m).currentProgram; } catch { /* */ }
    if (!prog) continue;
    if (par) { if (!prog.isReady()) waitList.push(prog); }
    else if (n) { try { prog.getUniforms(); } catch { /* reported on draw */ } }   // the link happens HERE, in this slice
  }
  return n;
}

export async function warmList(renderer, scene, camera, objects, { state = null, slice = 30, par = hasParallel(renderer), cancelled = () => false } = {}) {
  const t0 = performance.now(), list = objects.filter(OBJ), wait = [];
  let i = 0, programs = 0, slices = 0;
  const ls = lightsScene(scene);
  while (i < list.length) {
    if (cancelled()) break;
    const ts = performance.now(), restore = state ? state() : null;
    try { for (; i < list.length && performance.now() - ts < slice; i++) programs += compileOne(renderer, camera, ls, list[i], par, wait); }
    finally { if (restore) restore(); }
    slices++; await next();
  }
  // parallel compile: wait (without blocking) until every program has linked
  for (let k = 0; par && wait.length && k < 800 && !cancelled(); k++) { for (let j = wait.length - 1; j >= 0; j--) if (wait[j].isReady()) wait.splice(j, 1); if (wait.length) await new Promise(r => setTimeout(r, 10)); }
  return { programs, ms: Math.round(performance.now() - t0), slices, objects: list.length };
}

/** the scene's drawable objects (visible or not: LOD levels and pooled people / cars become visible later) */
export function collect(root) { const L = []; root.traverse(o => { if (OBJ(o)) L.push(o); }); return L; }

export function createWatcher(renderer, scene, getCamera, { state = () => null, prep = null, par = hasParallel(renderer), enabled = () => true, slice = 12 } = {}) {
  const seen = new WeakSet(), queue = [], hidden = new Set(), wait = [];
  let scanT = 0, paused = false, dead = false, busy = false;
  const stats = { scans: 0, queued: 0, programs: 0, hiddenMax: 0 };
  function scan() {
    scene.traverse(o => {
      if (!OBJ(o) || seen.has(o)) return;
      seen.add(o);
      if (prep) prep(o);
      const fresh = mats(o).filter(m => !compiled(renderer, m));
      if (!fresh.length) return;                                         // materials that already have a program: cache hit on draw
      queue.push(o); stats.queued++;
      // hidden through the MATERIAL (never compiled = every user of it is new), not object.visible / layers: game code reads
      // object.visible (hood sight lines, LOD, pools) and raycasts test layers
      for (const m of fresh) if (m.visible && !hidden.has(m)) { m.visible = false; m.userData._warmHid = 1; hidden.add(m); }
    });
    stats.hiddenMax = Math.max(stats.hiddenMax, hidden.size);
  }
  function unhide(m) { if (m.userData && m.userData._warmHid) { delete m.userData._warmHid; if (!m.visible) m.visible = true; } hidden.delete(m); }
  function show(o) { for (const m of mats(o)) if (hidden.has(m)) unhide(m); }
  function work() {
    if (!queue.length && !wait.length) return;
    const cam = getCamera(); if (!cam) return;
    const ts = performance.now(), restore = state() || null, ls = lightsScene(scene), w = [];
    try {
      while (queue.length && performance.now() - ts < slice) {
        const o = queue.shift(); stats.programs += compileOne(renderer, cam, ls, o, par, w);
        if (w.length) wait.push([o, w.splice(0)]); else show(o);
      }
    } finally { if (restore) restore(); }
    for (let j = wait.length - 1; j >= 0; j--) { const [o, ps] = wait[j]; if (ps.every(p => p.isReady())) { show(o); wait.splice(j, 1); } }
  }
  return {
    stats,
    get pending() { return queue.length + wait.length; },
    tick(now = performance.now()) {
      if (dead || paused || busy || !enabled()) return;
      busy = true;
      try { if (now - scanT > 350) { scanT = now; stats.scans++; scan(); } work(); }
      catch (e) { console.warn('[warm]', e); for (const m of [...hidden]) unhide(m); queue.length = 0; wait.length = 0; }
      finally { busy = false; }
    },
    /** mark everything that exists now as seen (it was compiled by a full warm-up) */
    adopt() { scene.traverse(o => { if (OBJ(o)) seen.add(o); }); },
    pause(on) { paused = !!on; },
    flush() { for (const m of [...hidden]) unhide(m); queue.length = 0; wait.length = 0; },
    dispose() { dead = true; for (const m of [...hidden]) unhide(m); queue.length = 0; wait.length = 0; },
  };
}
