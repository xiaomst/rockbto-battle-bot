// rockbto controller v1 — battle.training Armor (Season 2, s2.0.0)
//
// Draft: mbt + artillery + scout + drone (12 pts).
// Ideas over the starter:
//  - focus fire: the whole squad shoots one target (highest value, most damaged)
//  - range discipline: MBT holds 18-26 tiles from the focus instead of driving into it
//  - drone spotter: sensor 36, orbits the contested objective, feeds artillery
//  - artillery leads the target (shell flight time) and never fires near friendlies
//  - artillery conserves its 10 rounds for high-value targets, resupplies at spawn at 0
//  - scouts flee instead of feeding kills; nobody stacks (per-unit objective offsets)
const FP = 65536;
const FULL = 4096;

let R, MAP, SIDE, SPAWN, HILL, CANMOVE = false;
let focusId = 0;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
}
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileAt(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= MAP.width || ty >= MAP.height) return -1;
  return MAP.terrain[ty * MAP.width + tx];
}
function passable(x, y) {
  const t = tileAt(x, y);
  return t !== -1 && t !== 2 && t !== 4 && t !== 6; // water, rock, ruin
}

// steer toward a point with obstacle fan-out; returns order fields (or null to hold)
function moveOrder(u, spec, gx, gy) {
  if (!CANMOVE) return {};
  let want = angleTo(u.x, u.y, gx, gy);
  const offsets = [0, 341, -341, 683, -683, 1024, -1024];
  let ok = false;
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * 2 * Math.PI;
    if (passable(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; ok = true; break; }
  }
  if (!ok) return {};
  const d = angDiff(u.heading, want);
  const o = { steer: Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP))) };
  o.throttle = Math.abs(d) > 512 ? Math.round(FP * 0.2) : FP;
  if (u.blocked) { o.throttle = -FP; o.steer = FP; }
  return o;
}

const VALUE = { mbt: 4, artillery: 4, missile: 4, apc: 3, engineer: 3, scout: 2, drone: 1 };

function pickFocus(contacts) {
  let best = null, bestScore = -1e9;
  for (const c of contacts) {
    const v = VALUE[c.kind] || 1;
    const s = v * 2 - c.hpFrac / FP;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best;
}

function pickObjective(x, y) {
  let best = null, score = -1;
  for (const o of (MAP.objectives || [])) {
    if (o.owner === SIDE && o.state === "held") continue;
    const s = o.weight / (1 + dist(x, y, o.x, o.y) / FP);
    if (s > score) { score = s; best = o; }
  }
  return best;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "artillery", "scout", "drone"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    R = h.rules; MAP = h.map; SIDE = h.side;
    SPAWN = [h.map.spawns[h.side][0] * FP + FP / 2, h.map.spawns[h.side][1] * FP + FP / 2];
    HILL = [Math.floor(MAP.width / 2) * FP + FP / 2, Math.floor(MAP.height / 2) * FP + FP / 2];
    MAP.objectives = h.objectives;
  },

  tick(o) {
    CANMOVE = o.canMove;
    const units = [];
    // focus target: keep while visible, else re-pick
    let focus = null;
    for (const c of o.contacts) if (c.id === focusId) { focus = c; break; }
    if (!focus) { focus = pickFocus(o.contacts); focusId = focus ? focus.id : 0; }

    // nearest enemy to each unit (for flee / secondary gun)
    const alive = o.units.filter(u => u.alive);
    let idx = 0;
    for (const u of alive) {
      const spec = R.units[u.kind];
      const order = { id: u.id };
      let nearest = null, nearestD = Infinity;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d < nearestD) { nearestD = d; nearest = c; }
      }
      // objective anchor with per-unit lateral offset (avoid stacking)
      const obj = pickObjective(u.x, u.y);
      let ax = HILL[0], ay = HILL[1];
      if (obj) {
        const off = (idx - 1) * 3 * FP;
        const a = Math.atan2(obj.y - u.y, obj.x - u.x) + Math.PI / 2;
        ax = obj.x + Math.cos(a) * off;
        ay = obj.y + Math.sin(a) * off;
      }

      if (u.kind === "drone") {
        // orbit the objective at ~8 tiles; flee anything close (2x damage, 30 hp)
        if (nearest && nearestD < 16 * FP) {
          if (o.canMove) Object.assign(order, moveOrder(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y));
        } else if (o.canMove) {
          const ang = ((o.tick * 3) & (FULL - 1)) / FULL * 2 * Math.PI;
          Object.assign(order, moveOrder(u, spec, ax + Math.cos(ang) * 8 * FP, ay + Math.sin(ang) * 8 * FP));
        }
      } else if (u.kind === "artillery") {
        if (u.ammo === 0) {
          // resupply at own spawn
          const dSpawn = dist(u.x, u.y, SPAWN[0], SPAWN[1]);
          if (dSpawn > 2 * FP && o.canMove) Object.assign(order, moveOrder(u, spec, SPAWN[0], SPAWN[1]));
        } else {
          if (nearest && nearestD < spec.gun.minRange * 1.2) {
            if (o.canMove) Object.assign(order, moveOrder(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y));
          } else if (focus && dist(u.x, u.y, focus.x, focus.y) > 45 * FP) {
            if (o.canMove) Object.assign(order, moveOrder(u, spec, focus.x, focus.y));
          }
          // fire at predicted position of a high-value focus target
          if (focus && (VALUE[focus.kind] || 1) >= 3 && u.reload === 0) {
            const dTiles = dist(u.x, u.y, focus.x, focus.y) / FP;
            const flightTicks = (2 + 0.05 * dTiles) * 20;
            const rad = (focus.heading / FULL) * 2 * Math.PI;
            const px = focus.x + Math.cos(rad) * focus.speed * flightTicks;
            const py = focus.y + Math.sin(rad) * focus.speed * flightTicks;
            const pd = dist(u.x, u.y, px, py);
            if (pd >= spec.gun.minRange && pd <= spec.gun.maxRange) {
              let friendlyNear = false;
              for (const f of alive) {
                if (f.id !== u.id && dist(f.x, f.y, px, py) < 4.5 * FP) { friendlyNear = true; break; }
              }
              if (!friendlyNear) order.fire = [Math.round(px), Math.round(py)];
            }
          }
          // secondary MG if something gets close
          if (!order.fire && nearest && spec.secondary && u.reload2 === 0 && nearestD <= spec.secondary.maxRange) {
            order.fire = true;
          }
        }
      } else if (u.kind === "scout") {
        if (nearest && nearestD < 10 * FP) {
          Object.assign(order, moveOrder(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y));
        } else if (o.canMove) {
          Object.assign(order, moveOrder(u, spec, ax, ay));
        }
        if (focus && u.reload === 0) {
          const d = dist(u.x, u.y, focus.x, focus.y);
          if (d <= spec.gun.maxRange) {
            order.aimAt = [focus.x, focus.y];
            if (Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= spec.gun.aimTolerance) order.fire = true;
          }
        }
      } else {
        // mbt (and anything else direct-fire): hold range band, focus fire
        if (focus) {
          const d = dist(u.x, u.y, focus.x, focus.y);
          const maxR = spec.gun.maxRange;
          if (d < 18 * FP) {
            Object.assign(order, moveOrder(u, spec, u.x * 2 - focus.x, u.y * 2 - focus.y));
          } else if (d > 26 * FP && d < maxR * 3) {
            Object.assign(order, moveOrder(u, spec, focus.x, focus.y));
          } else if (d > maxR * 0.95 && o.canMove) {
            Object.assign(order, moveOrder(u, spec, ax, ay));
          }
          if (u.reload === 0 && d <= maxR) {
            order.aimAt = [focus.x, focus.y];
            if (Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= spec.gun.aimTolerance) order.fire = true;
          }
        } else if (o.canMove) {
          Object.assign(order, moveOrder(u, spec, ax, ay));
        }
      }
      units.push(order);
      idx++;
    }
    return { units };
  },
};
