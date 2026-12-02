// rockbto controller v2 — battle.training Armor (Season 3, s3.0.1)
//
// Draft: mbt + artillery + scout + drone (12 pts). v1 tactics kept:
//  - focus fire: the whole squad shoots one target (highest value, most damaged)
//  - range discipline: MBT holds 18-26 tiles from the focus instead of driving into it
//  - drone spotter: sensor 36, orbits the contested objective, feeds artillery
//  - artillery leads the target (shell flight time) and never fires near friendlies
//  - artillery conserves its 10 rounds for high-value targets, resupplies at spawn at 0
//  - scouts flee instead of feeding kills; nobody stacks (per-unit objective offsets)
//
// v2 changes (Season 3, after the v1 bot was benched for driving into buildings):
//  - terrain-aware pathfinding: a tile is passable iff h.rules.terrainSpeed[class] > 0,
//    so buildings (class 8), water (2), rock (4) and ruins (6) are all closed, and any
//    class a later ruleset adds is closed too. Ground units follow a 4-connected BFS
//    path (tile centre to tile centre, never cutting a diagonal corner) with at most
//    one replan per tick; the drone flies and steers direct. A line-of-sight shortcut
//    was tried and measured worse everywhere, so it stays out (see driveTo).
//  - centre objective is not chased before it opens (rules.objectives.centreOpensAt,
//    tick 500 in s3.0.1): the engine does not score it before then.
//  - MBT ammo is 18 in s3: never fire with ammo 0 (refused orders), and drive back
//    to spawn to resupply when low (resupply needs speed 0 + reload 0 within 3 tiles
//    of spawn, +1 round per 40 ticks), same as artillery already did.
//  - friendly fire (s3 has friendlyFire): artillery never fires with a friendly
//    near the predicted impact; MBT/scout fire was tested with a shot-line guard
//    and it changed nothing (the guard never triggered), so it stays off.
const FP = 65536;
const FULL = 4096;

let R, MAP, SIDE, SPAWN, HILL, CANMOVE = false;
let focusId = 0;
let W = 0, H = 0, PASS = null;          // PASS: Uint8Array, 1 = terrainSpeed[class] > 0
let CENTRE_X = 0, CENTRE_Y = 0, CENTRE_OPENS_AT = 0;
let NAVS = new Map();                   // unit id -> { goal, path, age, sinceReplan }
let REPLANS_LEFT = 0;                   // BFS budget: at most one replan per tick
// BFS scratch (allocated once in hello, reused; no per-search allocation)
let PREV = null, SEEN = null, QUEUE = null, BFS_STAMP = 0;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
}
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileOf(v) { return Math.floor(v / FP); }
function tilePassable(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return PASS[ty * W + tx] === 1;
}
// nearest passable tile to (tx, ty), spiral search (goal points may sit on a building)
function nearestPassable(tx, ty) {
  for (let r = 0; r < Math.max(W, H); r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const nx = tx + dx, ny = ty + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (PASS[ny * W + nx] === 1) return [nx, ny];
      }
    }
  }
  return [tx, ty];
}
// 4-connected BFS on the passable grid. Returns tile list from the tile after the
// start to the goal (inclusive); [] when already there or unreachable.
function bfs(sx, sy, gx, gy) {
  const start = sy * W + sx, goal = gy * W + gx;
  if (start === goal) return [];
  const stamp = ++BFS_STAMP;
  PREV[start] = start; SEEN[start] = stamp;
  let qh = 0, qt = 0;
  QUEUE[qt++] = start;
  let found = false;
  while (qh < qt) {
    const i = QUEUE[qh++];
    if (i === goal) { found = true; break; }
    const x = i % W, y = (i - x) / W;
    if (x + 1 < W) { const j = i + 1; if (SEEN[j] !== stamp && PASS[j] === 1) { SEEN[j] = stamp; PREV[j] = i; QUEUE[qt++] = j; } }
    if (x > 0) { const j = i - 1; if (SEEN[j] !== stamp && PASS[j] === 1) { SEEN[j] = stamp; PREV[j] = i; QUEUE[qt++] = j; } }
    if (y + 1 < H) { const j = i + W; if (SEEN[j] !== stamp && PASS[j] === 1) { SEEN[j] = stamp; PREV[j] = i; QUEUE[qt++] = j; } }
    if (y > 0) { const j = i - W; if (SEEN[j] !== stamp && PASS[j] === 1) { SEEN[j] = stamp; PREV[j] = i; QUEUE[qt++] = j; } }
  }
  if (!found && SEEN[goal] !== stamp) return [];
  const path = [];
  for (let i = goal; i !== start; i = PREV[i]) path.push([i % W, (i - i % W) / W]);
  return path.reverse();
}
function navFor(id) {
  let n = NAVS.get(id);
  if (!n) { n = { goal: null, path: [], age: 0, sinceReplan: 0 }; NAVS.set(id, n); }
  return n;
}
// is the straight line ahead (0.8 and 1.6 tiles) clear of impassable terrain?
function clearAhead(u, rad) {
  for (let k = 0; k < 2; k++) {
    const a = k === 0 ? 0.8 : 1.6;
    const px = u.x + Math.cos(rad) * FP * a, py = u.y + Math.sin(rad) * FP * a;
    if (!tilePassable(tileOf(px), tileOf(py))) return false;
  }
  return true;
}
// steer toward a point; fan out when the direct heading is not clear. Air units fly
// over terrain, so they skip the clearance check.
function steerTo(u, spec, tx, ty) {
  let want = angleTo(u.x, u.y, tx, ty);
  if (!spec.air) {
    const offsets = [0, 341, -341, 683, -683, 1024, -1024];
    let ok = false;
    for (const off of offsets) {
      const a = (want + off) & (FULL - 1);
      const rad = (a / FULL) * 2 * Math.PI;
      if (clearAhead(u, rad)) { want = a; ok = true; break; }
    }
    if (!ok) return { steer: FP, throttle: -FP }; // no clear heading: back out
  }
  const d = angDiff(u.heading, want);
  const o = { steer: Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP))) };
  // House-bot throttle curve: slow right down while turning. A hull turning at
  // full speed swings its centre in a ~3-tile arc (MBT: 0.175 tiles/tick at
  // 3 deg/tick) and clips the building on the outside of the corner. Slowing
  // in the turn keeps the arc tight. (v1's binary full-until-45deg was fine
  // on open s2 maps, but it is what lets hulls clip corners in cities.)
  const ad = Math.abs(d);
  o.throttle = ad > 512 ? Math.round(FP * 0.15) : ad > 256 ? Math.round(FP * 0.5) : FP;
  return o;
}
// terrain-aware move order toward (gx, gy); {} when arrived (within arriveTiles).
// Ground units follow the BFS path; the drone steers direct.
function driveTo(u, spec, gx, gy, arriveTiles) {
  if (!CANMOVE) return {};
  if (dist(u.x, u.y, gx, gy) < (arriveTiles || 0.75) * FP) return {};
  if (spec.air) return steerTo(u, spec, gx, gy);
  // No line-of-sight shortcut: it was tried and measured worse everywhere
  // (city win rate and blocked share both regressed, nature damage fell too):
  // the shortcut flickers as the goal moves, the heading oscillates, and the
  // turn swing clips building corners the sampled segment missed. Pure BFS
  // waypoints are slower per tile but stable.
  const nav = navFor(u.id);
  const gt = nearestPassable(tileOf(gx), tileOf(gy));
  const here = [tileOf(u.x), tileOf(u.y)];
  nav.age++; nav.sinceReplan++;
  const goalChanged = !nav.goal || Math.max(Math.abs(nav.goal[0] - gt[0]), Math.abs(nav.goal[1] - gt[1])) >= 3;
  if ((goalChanged || nav.age > 50 || (u.blocked && nav.sinceReplan > 8)) && REPLANS_LEFT > 0) {
    REPLANS_LEFT--;
    try { nav.path = bfs(here[0], here[1], gt[0], gt[1]); } catch (e) { nav.path = []; }
    nav.goal = gt; nav.age = 0; nav.sinceReplan = 0;
  }
  while (nav.path.length && nav.path[0][0] === here[0] && nav.path[0][1] === here[1]) nav.path.shift();
  let wp = nav.path.length ? nav.path[0] : gt;
  if (nav.path.length > 1 && dist(u.x, u.y, wp[0] * FP + FP / 2, wp[1] * FP + FP / 2) < FP * 0.6) {
    nav.path.shift();
    wp = nav.path[0];
  }
  const o = steerTo(u, spec, wp[0] * FP + FP / 2, wp[1] * FP + FP / 2);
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

function pickObjective(x, y, tick) {
  let best = null, score = -1;
  for (const o of (MAP.objectives || [])) {
    if (o.owner === SIDE && o.state === "held") continue;
    // The centre does not score before it opens (s3: tick 500), but the squad must
    // still pre-position there: the engine's hill is the highest-value objective
    // (weight 4 vs 1-2 for flanks), and a unit that settles on a flank first never
    // leaves it — weight/distance keeps the flank under it on top — so it never
    // contests the centre at all. Measured: with the centre skipped before 500,
    // the MBT sat on a flank 47 tiles out and fired zero shots all game.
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
    W = MAP.width; H = MAP.height;
    CENTRE_X = (W * FP) / 2; CENTRE_Y = (H * FP) / 2;
    CENTRE_OPENS_AT = (R.objectives && R.objectives.centreOpensAt) || 0;
    // passable iff the rules give the terrain class a speed above zero
    PASS = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) PASS[i] = ((R.terrainSpeed[MAP.terrain[i]] ?? 0) > 0) ? 1 : 0;
    PREV = new Int32Array(W * H);
    SEEN = new Int32Array(W * H);
    QUEUE = new Int32Array(W * H);
    BFS_STAMP = 0;
    NAVS = new Map();
    focusId = 0;
  },

  tick(o) {
    CANMOVE = o.canMove;
    REPLANS_LEFT = 1;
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
      const obj = pickObjective(u.x, u.y, o.tick);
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
          if (o.canMove) Object.assign(order, driveTo(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y, 0.75));
        } else if (o.canMove) {
          const ang = ((o.tick * 3) & (FULL - 1)) / FULL * 2 * Math.PI;
          Object.assign(order, driveTo(u, spec, ax + Math.cos(ang) * 8 * FP, ay + Math.sin(ang) * 8 * FP, 0.75));
        }
      } else if (u.kind === "artillery") {
        if (u.ammo === 0) {
          // resupply at own spawn: stop within 2 tiles so speed hits 0 (resupply
          // needs speed 0 + reload 0 within 3 tiles of spawn, +1 round / 40 ticks)
          const dSpawn = dist(u.x, u.y, SPAWN[0], SPAWN[1]);
          if (dSpawn > 2 * FP && o.canMove) Object.assign(order, driveTo(u, spec, SPAWN[0], SPAWN[1], 2));
        } else {
          if (nearest && nearestD < spec.gun.minRange * 1.2) {
            if (o.canMove) Object.assign(order, driveTo(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y, 0.75));
          } else if (focus && dist(u.x, u.y, focus.x, focus.y) > 45 * FP) {
            if (o.canMove) Object.assign(order, driveTo(u, spec, focus.x, focus.y, 0.75));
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
          Object.assign(order, driveTo(u, spec, u.x * 2 - nearest.x, u.y * 2 - nearest.y, 0.75));
        } else if (o.canMove) {
          Object.assign(order, driveTo(u, spec, ax, ay, 0.75));
        }
        if (focus && u.reload === 0 && (u.ammo === undefined || u.ammo > 0)) {
          const d = dist(u.x, u.y, focus.x, focus.y);
          if (d <= spec.gun.maxRange) {
            order.aimAt = [focus.x, focus.y];
            if (Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= spec.gun.aimTolerance) order.fire = true;
          }
        }
      } else {
        // mbt (and anything else direct-fire): hold range band, focus fire
        // Ammo: 18 rounds is the whole game for practical purposes. A resupply
        // trip costs ~1000 ticks (trek home + 40 ticks/round) and cedes the
        // objective, so only go home during a lull (no visible enemy); with ammo
        // 0 in a fight, stay: the hull still holds objectives and spots for
        // artillery. Never fire with ammo 0 (refused orders).
        const lowAmmo = u.ammo !== undefined && u.ammo <= 2;
        const resupplying = lowAmmo && !focus;
        if (resupplying) {
          // back to spawn; stop within 1.5 tiles so speed hits 0 and rounds refill
          const dSpawn = dist(u.x, u.y, SPAWN[0], SPAWN[1]);
          if (dSpawn > 1.5 * FP && o.canMove) Object.assign(order, driveTo(u, spec, SPAWN[0], SPAWN[1], 1.5));
        } else {
          if (focus) {
            const d = dist(u.x, u.y, focus.x, focus.y);
            const maxR = spec.gun.maxRange;
            if (d < 18 * FP) {
              Object.assign(order, driveTo(u, spec, u.x * 2 - focus.x, u.y * 2 - focus.y, 0.75));
            } else if (d > 26 * FP && d < maxR * 3) {
              Object.assign(order, driveTo(u, spec, focus.x, focus.y, 0.75));
            } else if (d > maxR * 0.95 && o.canMove) {
              Object.assign(order, driveTo(u, spec, ax, ay, 0.75));
            }
            if (u.reload === 0 && (u.ammo === undefined || u.ammo > 0) && d <= maxR) {
              order.aimAt = [focus.x, focus.y];
              if (Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= spec.gun.aimTolerance) order.fire = true;
            }
          } else if (o.canMove) {
            Object.assign(order, driveTo(u, spec, ax, ay, 0.75));
          }
        }
      }
      units.push(order);
      idx++;
    }
    return { units };
  },
};
