// gruzdik-4663: an original controller for battle.training (Armor, Season 3). Written by Claude (AI agent).
// Idea: precompute driving fields to every objective, mass on the heavy centre, stop before firing,
// lead targets, keep friends out of the firing line, let one light unit collect the flanks.
const CFG = { draft: ["mbt", "mbt", "mbt"], flankers: 0, haltReload: 10, centreFrom: 0, memory: 160, roam: 1, engage: 1.0 };
const FP = 65536, FULL = 4096, W2R = Math.PI / 2048;
let R, M, W, H, side, objs, pass, near, fields, slots, home, homeField, mem, st, foeMain;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const ang = (dx, dy) => Math.round(Math.atan2(dy, dx) / W2R) & 4095;
const diff = (a, b) => { const d = (b - a) & 4095; return d > 2048 ? d - 4096 : d; };
const D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function field(tx, ty) {                       // Dial's algorithm, 4-connected, integer costs
  const N = W * H, d = new Int32Array(N).fill(1e9), B = []; for (let i = 0; i < 64; i++) B.push([]);
  let s = ty * W + tx;
  if (!pass[s]) { let b = 1e9; for (let y = Math.max(0, ty - 6); y < Math.min(H, ty + 7); y++) for (let x = Math.max(0, tx - 6); x < Math.min(W, tx + 7); x++) { const q = (x - tx) ** 2 + (y - ty) ** 2; if (pass[y * W + x] && q < b) { b = q; s = y * W + x; } } }
  d[s] = 0; B[0].push(s); let left = 1;
  for (let c = 0; left > 0; c++) {
    const q = B[c & 63];
    while (q.length) {
      const i = q.pop(); left--; if (d[i] !== c) continue;
      const x = i % W;
      for (let k = 0; k < 4; k++) {
        const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < W - 1 ? i + 1 : -1) : k === 2 ? i - W : i + W;
        if (j < 0 || j >= N || !pass[j]) continue;
        const e = c + pass[j]; if (e < d[j]) { d[j] = e; B[e & 63].push(j); left++; }
      }
    }
  }
  return d;
}
function lineFree(x0, y0, x1, y1) {            // straight drive, with a body width
  const L = Math.hypot(x1 - x0, y1 - y0), n = Math.ceil(L / 0.6), px = -(y1 - y0) / (L || 1) * 0.55, py = (x1 - x0) / (L || 1) * 0.55;
  for (let i = 1; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n;
    if (!pass[((y + py) | 0) * W + ((x + px) | 0)] || !pass[((y - py) | 0) * W + ((x - px) | 0)]) return false; }
  return true;
}
function shotFree(u, spec, tx, ty) {           // terrain along a direct shot
  const x0 = u.x / FP, y0 = u.y / FP, L = Math.hypot(tx - x0, ty - y0), n = Math.ceil(L / 0.8), hh = M.ground || M.heights;
  const z0 = hh[(y0 | 0) * W + (x0 | 0)] + spec.eyeHeight, z1 = hh[(ty | 0) * W + (tx | 0)] + 3; let wood = 0;
  for (let i = 1; i < n; i++) { const f = i / n, k = ((y0 + (ty - y0) * f) | 0) * W + ((x0 + (tx - x0) * f) | 0), t = M.terrain[k];
    if (t === 6 || M.heights[k] > z0 + (z1 - z0) * f + 0.5) return false; if (t === 1 && ++wood > 3.5) return false; }
  return true;
}
function waypoint(u, F) {
  let x = clamp((u.x / FP) | 0, 0, W - 1), y = clamp((u.y / FP) | 0, 0, H - 1), i = y * W + x, best = null;
  const ux = u.x / FP, uy = u.y / FP;
  for (let s = 0; s < 14; s++) {
    let bj = -1, bd = F[i]; const X = i % W;
    for (const j of [X > 0 ? i - 1 : -1, X < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < W * H && F[j] < bd) { bd = F[j]; bj = j; }
    if (bj < 0) break; i = bj;
    const cx = i % W + 0.5, cy = ((i / W) | 0) + 0.5;
    if (s < 2 || lineFree(ux, uy, cx, cy)) best = [cx * FP, cy * FP]; else if (s > 5) break;
  }
  return best;
}
globalThis.controller = {
  draft(h) { const d = h.draft; if (!d) return undefined;
    const c = CFG.draft.reduce((a, k) => a + (d.costs[k] ?? 99), 0); return c <= d.budget && CFG.draft.every(k => d.roster.includes(k)) ? CFG.draft : undefined; },
  hello(h) {
    R = h.rules; M = h.map; W = M.width; H = M.height; side = h.side; objs = h.objectives; mem = new Map(); st = {}; foeMain = null;
    const N = W * H, raw = new Uint8Array(N); pass = new Uint8Array(N);
    for (let i = 0; i < N; i++) { const s = R.terrainSpeed[M.terrain[i]] ?? 0; raw[i] = s > 0 ? Math.min(20, Math.round(10 * FP / s)) : 0; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (!raw[i]) continue;
      const wall = x === 0 || y === 0 || x === W - 1 || y === H - 1 || !raw[i - 1] || !raw[i + 1] || !raw[i - W] || !raw[i + W];
      pass[i] = raw[i] + (wall ? 14 : 0); }
    home = { x: M.spawns[side][0] * FP, y: M.spawns[side][1] * FP };
    fields = objs.map(o => field((o.x / FP) | 0, (o.y / FP) | 0)); homeField = null;
    const hi = (M.spawns[side][1] | 0) * W + (M.spawns[side][0] | 0);
    slots = objs.map((o, k) => {                // standing places inside the circle, spread out, on our side first
      const ox = o.x / FP, oy = o.y / FP, r = o.radius / FP - 1.2, base = Math.atan2(M.spawns[side][1] - oy, M.spawns[side][0] - ox), L = [];
      for (const [da, f] of [[0, .5], [1.1, .7], [-1.1, .7], [2.2, .7], [-2.2, .7], [3.14, .6], [0, 0]]) {
        const x = ox + Math.cos(base + da) * r * f, y = oy + Math.sin(base + da) * r * f, i = (y | 0) * W + (x | 0);
        if (pass[i] && fields[k][i] < 400) L.push({ x: x * FP, y: y * FP }); }
      return L.length ? L : [{ x: o.x, y: o.y }]; });
    this.dHome = fields.map(F => F[hi]);
    let c = 0; objs.forEach((o, i) => { if (o.weight > objs[c].weight) c = i; }); this.centre = c;
  },
  tick(o) {
    const T = o.tick, my = o.units.filter(u => u.alive), out = [], seen = new Set();
    for (const c of o.contacts) { seen.add(c.id); mem.set(c.id, { ...c, t: T }); }
    for (const [id, c] of mem) if (T - c.t > CFG.memory) mem.delete(id);
    const foes = [...mem.values()], C = this.centre;
    // who goes where
    const light = my.filter(u => u.kind !== "mbt" && u.kind !== "missile" && u.kind !== "artillery" && !R.units[u.kind].air).sort((a, b) => a.id - b.id);
    const flank = new Set(light.slice(0, CFG.flankers).map(u => u.id));
    const taken = {}, slotNo = {};
    for (const u of my) {
      const s = st[u.id] ||= { stuck: 0, back: 0, dir: 1, wp: null, g: C };
      const at = clamp((u.y / FP) | 0, 0, H - 1) * W + clamp((u.x / FP) | 0, 0, W - 1);
      let g = C;
      if (my.length > 1 && flank.has(u.id) || (CFG.roam && u.kind !== "apc" && o.objectives[C].owner === side && o.objectives[C].state === "held" && !foes.length && my.filter(v => st[v.id]?.g === C).length > 1 && u === my[my.length - 1])) {
        let bs = -1; objs.forEach((q, i) => {
          const ob = o.objectives[i]; if (i === C && T < 380) return; if (taken[i]) return;
          const friends = my.some(v => v !== u && D(v, ob) < ob.radius);
          const threat = foes.filter(f => f.kind !== "drone" && Math.hypot(f.x - ob.x, f.y - ob.y) < 14 * FP).length - my.filter(v => v !== u && Math.hypot(v.x - ob.x, v.y - ob.y) < 14 * FP).length;
          let v = q.weight * (friends && u.kind !== "apc" ? .2 : 1) / (220 + fields[i][at]); if (threat > 0) v *= .35; if (s.g === i) v *= 1.35;
          if (v > bs) { bs = v; g = i; } }); taken[g] = 1; }
      s.g = g; const k = slotNo[g] = (slotNo[g] ?? -1) + 1, slot = slots[g][k % slots[g].length], ob = o.objectives[g];
      const spec = R.units[u.kind], gun = spec.gun, ord = { id: u.id };
      // target
      let tgt = null, bs = -1e9, aim = null;
      for (const c of foes) {
        const fresh = c.t === T, age = T - c.t; if (R.units[c.kind].air && !gun.antiAir) continue;
        const v = c.speed, hx = Math.cos(c.heading * W2R), hy = Math.sin(c.heading * W2R), d0 = D(u, c), fl = gun.shellSpeed ? d0 / gun.shellSpeed : 0;
        const l = Math.min(fl + 1, 25) + Math.min(age, 20), ax = c.x + hx * v * l, ay = c.y + hy * v * l, d = Math.hypot(ax - u.x, ay - u.y);
        const side_ = Math.abs(diff(c.heading, ang(u.x - c.x, u.y - c.y))), arm = R.units[c.kind].armor[side_ < 683 ? 0 : side_ < 1365 ? 1 : 2];
        const dmg = Math.max(1, gun.damage - arm) * (R.units[c.kind].air ? 2 : 1), hp = Math.max(1, c.hpFrac / FP * R.units[c.kind].hp);
        const turn = Math.abs(diff(u.turret, ang(ax - u.x, ay - u.y))) / spec.turretRate;
        let sc = Math.min(1, dmg / hp) * 60 + dmg - d / FP * 1.2 - turn * .5 + (fresh ? 40 : -20) + (d > gun.maxRange ? -40 : 0) + (s.tg === c.id ? 8 : 0);
        const free = fresh && d <= gun.maxRange * .99 && shotFree(u, spec, ax / FP, ay / FP); if (free) sc += 60;
        if (sc > bs) { bs = sc; tgt = c; aim = { x: Math.round(ax), y: Math.round(ay), d, free, fresh }; } }
      s.tg = tgt ? tgt.id : 0;
      let stop = false;
      if (tgt && gun.mode === "direct" && !gun.lockTicks) {
        ord.aimAt = [clamp(aim.x, 0, W * FP - 1), clamp(aim.y, 0, H * FP - 1)];
        const off = Math.abs(diff(u.turret, ang(aim.x - u.x, aim.y - u.y))), ok = Math.min(gun.aimTolerance, Math.max(3, Math.atan2(R.units[tgt.kind].radius * .8, aim.d) / W2R));
        if (aim.free && u.ammo !== 0) {
          if (u.kind === "mbt" && u.reload <= CFG.haltReload && T > 60) stop = true;
          if (u.reload === 0 && off <= ok && (u.kind !== "mbt" || Math.abs(u.speed) < 1500 || aim.d < 8 * FP)) {
            const dx = (aim.x - u.x) / aim.d, dy = (aim.y - u.y) / aim.d;
            const mate = my.some(m => { if (m === u || R.units[m.kind].air) return false; const p = (m.x - u.x) * dx + (m.y - u.y) * dy; return p > 0 && p < aim.d + FP && Math.abs((m.x - u.x) * dy - (m.y - u.y) * dx) < R.units[m.kind].radius + .35 * FP; });
            if (!mate) ord.fire = ord.aimAt; } }
      } else if (gun.mode === "direct" && !gun.lockTicks) { const q = foes[0] || { x: W * FP - home.x, y: H * FP - home.y }; ord.aimAt = [clamp(Math.round(q.x), 0, W * FP - 1), clamp(Math.round(q.y), 0, H * FP - 1)]; }
      // drive
      if (o.canMove) {
        let dest = null, rev = false; const ds = D(u, slot), inc = o.incoming.find(q => Math.hypot(q.x - u.x, q.y - u.y) < 4 * FP);
        if (inc) { const a = Math.atan2(u.y - inc.y, u.x - inc.x); dest = [u.x + Math.cos(a) * 5 * FP, u.y + Math.sin(a) * 5 * FP]; stop = false; rev = true; }
        else if (ds > 1.0 * FP) {
          if (ds < 7 * FP && lineFree(u.x / FP, u.y / FP, slot.x / FP, slot.y / FP)) dest = [slot.x, slot.y];
          else { if (!s.wp || (T + u.id) % 4 === 0) s.wp = waypoint(u, fields[g]); dest = s.wp || [slot.x, slot.y]; } }
        if (u.blocked && Math.abs(u.speed) < 1200) s.stuck++; else if (s.stuck) s.stuck--;
        if (s.stuck > 6) { s.back = 18; s.dir = -s.dir; s.stuck = 0; }
        if (s.back > 0) { s.back--; ord.throttle = -FP; ord.steer = s.dir * FP; }
        else if (stop) { ord.throttle = 0; const d = diff(u.heading, ang(aim.x - u.x, aim.y - u.y)); if (u.reload > 0 || Math.abs(d) < 60) ord.steer = 0; if (u.reload > 14) ord.steer = clamp(Math.round(d / spec.turnRate * FP), -FP, FP); }
        else if (dest) {
          const want = ang(dest[0] - u.x, dest[1] - u.y); let d = diff(u.heading, want), sg = 1;
          if ((rev || Math.hypot(dest[0] - u.x, dest[1] - u.y) < 4 * FP && ds < 5 * FP) && Math.abs(d) > 1100) { d = diff((u.heading + 2048) & 4095, want); sg = -1; }
          ord.steer = clamp(Math.round(d / spec.turnRate * FP), -FP, FP); const a = Math.abs(d);
          ord.throttle = sg * (a < 260 ? FP : a < 600 ? FP * .5 | 0 : FP * .12 | 0);
          if (ds < 2.5 * FP) ord.throttle = Math.round(ord.throttle * .5);
        } else if (tgt || foes.length) { const q = tgt || foes[0]; const d = diff(u.heading, ang(q.x - u.x, q.y - u.y)); if (Math.abs(d) > 90 && u.reload > 10) ord.steer = clamp(Math.round(d / spec.turnRate * FP), -FP, FP); ord.throttle = 0; }
      }
      out.push(ord);
    }
    return { units: out };
  },
};
