// A golden retriever lives in the yard at the top of the page. It wanders, sniffs around,
// sits, naps, and plays fetch: click the yard to throw its ball, hover over the dog to pet it
// (press and hold on a phone), and click the dog to set off the zoomies.
//
// Everything is procedural. Each leg runs its own phase within real quadruped gaits (walk, trot
// and rotary gallop), so paws stay planted until they lift and then swing through in smooth loops;
// two-bone IK places the joints, and the spine bends with the gallop. Speed, poses and the head
// move on springs, so nothing starts or stops abruptly. Ears, tail and collar tag swing with the
// body's motion, the tail wags side to side in 3D, and the dog turns around through facing you.
(function () {
  const canvas = document.getElementById("yard");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TAU = Math.PI * 2;

  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);
  const rand = (a, b) => a + Math.random() * (b - a);
  const wrap = (x) => ((x % 1) + 1) % 1;
  // exponential approach to a target with time constant tau, in seconds
  const toward = (x, target, dt, tau) => x + (target - x) * (1 - Math.exp(-dt / tau));
  // a critically damped spring on o[k]: it eases toward target with no sudden jumps in speed; w sets how fast
  function springTo(o, k, target, dt, w) {
    const v = k + "V";
    o[v] = (o[v] || 0) + (w * w * (target - o[k]) - 2 * w * (o[v] || 0)) * dt;
    o[k] += o[v] * dt;
  }
  // a point given in a frame {x, y, a}: an origin and a rotation
  function at(f, x, y) {
    const c = Math.cos(f.a), s = Math.sin(f.a);
    return { x: f.x + x * c - y * s, y: f.y + x * s + y * c };
  }
  function rot(x, y, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return { x: x * c - y * s, y: x * s + y * c };
  }
  // piecewise smooth curve through [t, value] keys
  function keys(k, ks) {
    for (let i = 1; i < ks.length; i++) {
      if (k <= ks[i][0]) {
        const [t0, v0] = ks[i - 1], [t1, v1] = ks[i];
        return lerp(v0, v1, ease(clamp((k - t0) / (t1 - t0), 0, 1)));
      }
    }
    return ks[ks.length - 1][1];
  }

  // ---- page, colors, input ----

  let W = 0, H = 0, G = 0, S = 1, dpr = 1;
  let now = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height; G = H * 0.8;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    S = clamp(W / 640, 0.9, 1.45); // pixels per dog unit; the dog stands about 30 units at the withers
  }
  const xmin = () => 32 * S, xmax = () => W - 32 * S;

  function rgb(c) {
    if (c[0] === "#") {
      const h = c.length === 4 ? c.slice(1).replace(/./g, "$&$&") : c.slice(1, 7);
      const n = parseInt(h, 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = c.match(/[\d.]+/g);
    return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
  }
  const mix = (a, b, t) => "rgb(" + a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",") + ")";

  let pal = null;
  function palette() {
    const s = getComputedStyle(document.documentElement);
    const v = (n, d) => s.getPropertyValue(n).trim() || d;
    const coat = rgb(v("--dog", "#d39a4f")), light = rgb(v("--dog-light", "#f0d6a6")), dark = rgb(v("--dog-dark", "#a8733a"));
    pal = {
      ink: v("--text", "#2b2b2b"), soft: v("--link-line", "#c9c5bd"), collar: v("--accent", "#3e6f9e"),
      coat: `rgb(${coat})`, hi: mix(coat, light, 0.28), lo: mix(coat, dark, 0.5),
      muzzle: mix(coat, light, 0.3),
      ear: mix(coat, dark, 0.32), far: mix(coat, dark, 0.62), rim: mix(coat, dark, 0.9),
    };
  }
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", palette);
  new MutationObserver(palette).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });

  const ptr = { x: -1e4, y: -1e4, at: -1e9, over: false, overAt: 0, offAt: 0, press: false, pressAt: 0, touch: false, tapAt: -1e9 };
  function toCanvas(e) {
    const r = canvas.getBoundingClientRect();
    ptr.x = e.clientX - r.left; ptr.y = e.clientY - r.top; ptr.at = now;
    ptr.touch = e.pointerType === "touch";
  }
  // the dog watches the pointer while it's moving near the yard
  const watching = (t) => now - ptr.at < t && ptr.y > -120 && ptr.y < H + 320 && ptr.x > -60 && ptr.x < W + 60;

  // ---- the ball ----

  const ball = { x: 0, y: 0, vx: 0, vy: 0, r: 3, spin: 0, squash: 0, held: false, rest: true, acc: 0 };
  const grav = () => 470 * S; // 9.8 m/s² at the dog's scale
  const BALL_STEP = 1 / 240;

  // Advances a ball by h seconds. Returns the impact speed when it bounces.
  function stepBall(b, h) {
    if (b.held || b.rest) return 0;
    let hit = 0;
    b.vy += grav() * h;
    b.x += b.vx * h; b.y += b.vy * h;
    b.spin += (b.vx * h) / b.r;
    const floor = G - b.r;
    if (b.y >= floor) {
      b.y = floor;
      if (b.vy > 40 * S) {
        hit = b.vy;
        b.squash = Math.min(1, b.vy / (300 * S));
        b.vy *= -0.56;
        b.vx *= 0.86;
      } else {
        b.vy = 0;
        b.vx *= Math.exp(-h / 0.8); // rolling on grass
        if (Math.abs(b.vx) < 2 * S) { b.vx = 0; b.rest = true; }
      }
    }
    const lo = b.r + 2, hi = W - b.r - 2;
    if (b.x < lo || b.x > hi) { b.x = clamp(b.x, lo, hi); b.vx *= -0.5; }
    b.squash = Math.max(0, b.squash - h * 9);
    return hit;
  }
  // where the ball will be in t seconds
  function ballAhead(t) {
    const c = { ...ball };
    for (let s = 0; s < t; s += 1 / 60) stepBall(c, 1 / 60);
    return c;
  }
  function launch(vx, vy) {
    Object.assign(ball, { vx, vy, held: false, rest: false });
  }

  // ---- the dog's body ----

  // shoulder and hip joint heights for each pose, in dog units (y is down, the ground is 0)
  const POSES = {
    stand: { sh: -21, hp: -21.3 },
    sit: { sh: -22.4, hp: -8.4 },
    lie: { sh: -8.4, hp: -7 },
    bow: { sh: -9.2, hp: -22 },
  };
  // When each leg (near hind, near front, far hind, far front) comes round in the stride:
  // a walk sets the feet down one after another, a run bounds, hind pair then front pair.
  const WALK_OFF = [0, 0.75, 0.5, 0.25], RUN_OFF = [0, 0.5, 0.18, 0.68];
  const WALK = 28, TROT = 95, RUN = 340, ZOOM = 380; // dog units per second
  const ACCEL = 650, DECEL = 900;
  const TORSO = 23.5, SH_X = 11.75;     // distance between shoulder and hip joints; where the shoulder sits
  const HS = 0.7;                       // the head is drawn in its own units, scaled by this
  const NECK = 10, MOUTH = { x: 12.6 * HS, y: 3.4 * HS };
  const PAW_Y = -1.5;                   // a planted paw's center
  const PASTERN = 3.6, HOCK = 5.5;      // lengths of the front pastern and the rear pastern below the hock
  const EAR = 10.5 * HS, TAIL_N = 7, TAIL_SEG = 2.9;
  const REST_OFF = [-3, -4.5, -1.6, -3]; // where each paw rests relative to its shoulder or hip
  const FAR = { x: 1.8, y: -0.7 };      // the far legs' roots, a little forward and up

  function newDog(x) {
    const d = {
      x, v: 0, a: 0, face: 1, turn: 0, acc: 0,
      phase: 0, going: false, gaitW: 0, runs: false, runW: 0,
      sh: POSES.stand.sh, hp: POSES.stand.hp, dipF: 0, lean: 0,
      legs: [0, 1, 2, 3].map((i) => ({
        i, front: i % 2 === 1, near: i < 2, planted: true, x: 0, y: PAW_Y, k: 0,
        fromRel: 0, fromY: PAW_Y, anchor: null, landed: 0, distal: 0, toe: 0, free: false, scap: 0,
      })),
      head: { x: 21, y: -33, vx: 0, vy: 0, p: 0.05, vp: 0 },
      nlp: null, jaw: 0, tongue: 0, open: 1, blinkAt: 1.5, blinkT: -1, squint: 0, brow: 0, perk: 0, sniff: 0,
      breath: 0, heat: 0, sleepy: 0, wagPhase: 0, wag: 0.3, wagF: 1.6, tailUp: 0.45, tuck: 0,
      tail: Array.from({ length: TAIL_N }, () => ({ p: 0.4, y: 0, vp: 0, vy: 0 })),
      ears: [{ x: 0, y: 0, vx: 0, vy: 0 }, { x: 0, y: 0, vx: 0, vy: 0 }], tag: { x: 0, y: 0, vx: 0, vy: 0 },
      shake: 0, shakeT: 0, pupil: { x: 0, y: 0 }, lookAim: 0,
      baseVy: 0, baseY: null, ready: false,
    };
    return d;
  }
  let dog = null;

  // dog units, relative to the dog, from page pixels and back
  const local = (X, Y) => ({ x: (X - dog.x) / (dog.face * S), y: (Y - G) / S });
  const world = (p) => ({ x: dog.x + p.x * dog.face * S, y: G + p.y * S });

  // ---- the dog's mind ----

  let brain = { s: "idle", t: 0, d: {} };
  let lastPlay = -1e9, gaze = { x: 0, y: 0, until: 0 }, fx = [];

  function go(s, d = {}) {
    brain = { s, t: 0, d, prev: brain.s === "pet" ? brain.prev : brain.s };
  }

  function plan() {
    return {
      tx: null, speed: WALK, arrive: 3, back: false, face: 0, pose: "stand",
      neck: 0.95, pitch: 0.05, mouth: null, look: null, lookW: 0.75, locked: false,
      tailUp: 0.1, wag: 0.3, wagF: 1.6, jaw: -1, eyes: 1, squint: 0, perk: 0, brow: 0, dip: 0, shake: 0, tuck: 0,
    };
  }

  // something interesting to look at
  function gazePoint() {
    if (watching(3)) return { x: ptr.x, y: ptr.y };
    if (!ball.rest && !ball.held) return { x: ball.x, y: ball.y };
    if (now > gaze.until) {
      const r = Math.random();
      gaze = r < 0.3 && !ball.held
        ? { x: ball.x, y: ball.y, until: now + rand(1, 2.5) }
        : { x: dog.x + dog.face * rand(-80, 260) * S, y: G - rand(-10, 90) * S, until: now + rand(1.5, 4) };
    }
    return gaze;
  }
  const behind = (x) => (x - dog.x) * dog.face < -24 * S;
  const standing = () => dog.sh < -17.5 && dog.hp < -17.5;
  // where to stand so the mouth is at x
  const reachFor = (x, reach = 22) => {
    const f = Math.sign(x - dog.x) || dog.face;
    return { tx: x - f * reach * S, f };
  };

  function chooseNext() {
    const r = Math.random(), bored = now - lastPlay;
    if (bored > 45 && r < 0.4) return go("lie");
    if (ball.rest && !ball.held && dog.heat < 0.4 && r < 0.16) return go("selfplay");
    if (r < 0.34) return go("sit");
    if (r < 0.56) return go("sniff");
    if (r < 0.78) return go("wander");
    if (r < 0.86) return go("shake");
    go("idle");
  }

  const STATES = {
    idle(it) {
      const b = brain;
      b.d.dur ??= rand(2.5, 6);
      it.look = gazePoint();
      if (watching(2) && behind(ptr.x) && b.t > 0.8) it.face = -dog.face; // turn to see you
      if (b.t > b.d.dur) chooseNext();
    },
    wander(it) {
      const b = brain;
      if (b.d.tx == null) {
        let x;
        do x = rand(xmin(), xmax()); while (Math.abs(x - dog.x) < 70 * S && W > 300);
        b.d.tx = x; b.d.v = rand(22, 34);
      }
      it.tx = b.d.tx; it.speed = b.d.v;
      it.look = watching(2) ? ptr : null;
      it.wag = 0.35;
      if (b.arrived) go("idle", { dur: rand(1, 3) });
    },
    sniff(it) {
      const b = brain;
      if (b.d.tx == null) {
        const dir = Math.random() < 0.7 ? dog.face : -dog.face;
        b.d.tx = clamp(dog.x + dir * rand(40, 150) * S, xmin(), xmax());
        b.d.linger = rand(1.2, 2.6);
      }
      it.tx = b.d.tx; it.speed = 14; it.locked = true;
      // nose down along the ground
      const ahead = dog.x + dog.face * (21 + 1.5 * Math.sin(now * 2.3)) * S;
      it.mouth = { x: ahead, y: G - (1.2 + 0.8 * Math.sin(now * 3.1)) * S };
      it.pitch = 1.15; it.tailUp = 0.25; it.wag = 0.25; it.wagF = 1.2; it.jaw = 0;
      dog.sniff = 1;
      if (b.arrived) {
        b.d.stop ??= b.t;
        if (b.t - b.d.stop > b.d.linger) go(Math.random() < 0.35 ? "sniff" : "idle", { dur: rand(1, 3) });
      }
    },
    sit(it) {
      const b = brain;
      b.d.dur ??= rand(5, 11);
      it.pose = "sit"; it.neck = 1.1; it.pitch = -0.05;
      it.look = gazePoint();
      it.tailUp = -0.1; it.wag = watching(3) ? 0.55 : 0.2; it.wagF = 1.8;
      if (watching(2) && behind(ptr.x) && b.t > 1.5) { go("idle", { dur: 0.6 }); return; }
      if (b.t > b.d.dur) now - lastPlay > 35 ? go("lie") : go("idle", { dur: rand(1, 3) });
    },
    lie(it) {
      const b = brain;
      b.d.dur ??= rand(8, 15);
      it.pose = "lie"; it.neck = 0.8; it.pitch = 0.08;
      it.look = gazePoint();
      it.tailUp = -0.25; it.wag = 0.15; it.wagF = 1.2;
      if (b.t > b.d.dur) now - lastPlay > 25 ? go("sleep") : go("idle", { dur: rand(1, 3) });
    },
    sleep(it) {
      const b = brain;
      b.d.dur ??= rand(28, 60);
      it.pose = "lie"; it.neck = -0.5; it.pitch = 0.2; it.locked = true;
      it.eyes = 0; it.jaw = 0; it.tailUp = -0.35; it.wag = ptr.over ? 0.3 : 0; it.wagF = 1.3; it.perk = -0.4;
      dog.sleepy = 1;
      b.d.z ??= 1.5;
      if (b.t > b.d.z) { b.d.z = b.t + rand(1.4, 2.2); spawnZ(); }
      if (b.t > b.d.dur) go("stretch");
    },
    stretch(it) {
      const b = brain;
      it.pose = b.t < 1.6 ? "bow" : "stand";
      it.neck = 0.55; it.pitch = -0.35; it.locked = true;
      it.jaw = b.t > 0.4 && b.t < 1.2 ? 0.85 : 0; it.eyes = b.t > 0.3 && b.t < 1.3 ? 0.2 : 1;
      it.tailUp = 0.3; it.wag = 0.2;
      if (b.t > 2.2) go(Math.random() < 0.5 ? "shake" : "idle");
    },
    getup(it) {
      it.look = gazePoint(); it.perk = 0.6; it.brow = 1;
      if (standing() && brain.t > 0.1) go(brain.d.then || "idle");
    },
    bow(it) {
      const b = brain;
      it.pose = "bow"; it.neck = 0.75; it.pitch = -0.1; it.locked = true;
      it.look = !ball.held && !ball.rest ? ball : gazePoint();
      it.tailUp = 0.95; it.wag = 0.8; it.wagF = 3.6; it.perk = 0.6; it.brow = 1;
      if (b.t > (b.d.dur || 0.55)) go(b.d.then || "idle");
    },
    chase(it) {
      const b = brain;
      if (ball.held) return go("grab");
      it.look = ball; it.perk = 0.5; it.brow = 1; it.tailUp = 0.55; it.wag = 0.25; it.wagF = 2;
      if (b.t < (b.d.delay || 0)) { it.locked = true; it.neck = 1.0; return; }
      const dist = Math.abs(ball.x - dog.x);
      const p = ballAhead(clamp(dist / (RUN * S), 0, 0.7));
      const { tx } = reachFor(p.x);
      it.tx = tx; it.speed = RUN; it.arrive = 1.5; it.back = true;
      // reach for it with the mouth once it's close and low enough
      const m = world(MOUTH_W);
      if (Math.abs(ball.x - m.x) < 46 * S && G - ball.y < 40 * S) {
        const q = ballAhead(0.06);
        it.mouth = { x: q.x, y: q.y }; it.jaw = 0.55;
        it.pitch = G - ball.y < 10 * S ? 1.0 : 0.2;
        it.dip = clamp(1 - (G - ball.y) / (14 * S), 0, 1);
      }
      if (b.t > 14) go("idle");
    },
    grab(it) {
      const b = brain;
      it.neck = 0.95; it.pitch = -0.1; it.locked = true;
      it.pitch += b.t > 0.12 && b.t < 0.5 ? Math.sin(b.t * 48) * 0.16 : 0; // a little shake of the prize
      it.tailUp = 0.85; it.wag = 0.7; it.wagF = 3.2; it.perk = 0.3;
      if (b.t > 0.65) go(b.d.self ? "toss" : "carry");
    },
    carry(it) {
      const b = brain;
      // bring it back to you
      if (ptr.at > -1e8 && (watching(10) || now - ptr.tapAt < 30)) b.d.x = clamp(ptr.x, xmin(), xmax());
      b.d.x ??= clamp(W * rand(0.3, 0.7), xmin(), xmax());
      const { tx } = reachFor(b.d.x, 12);
      it.tx = tx; it.speed = TROT; it.arrive = 4;
      it.neck = 1.05; it.pitch = -0.08; it.locked = true;
      it.tailUp = 0.95; it.wag = 0.55; it.wagF = 2.6; it.perk = 0.2;
      if (b.arrived || b.t > 12) go("drop");
    },
    drop(it) {
      const b = brain;
      it.locked = true;
      it.neck = b.t < 0.55 ? 0.2 : 1.0; it.pitch = b.t < 0.55 ? 0.8 : 0;
      it.tailUp = 0.8; it.wag = 0.6; it.wagF = 2.8;
      if (ball.held && b.t > 0.42) {
        ball.held = false; ball.rest = false;
        ball.vx = dog.face * 18 * S; ball.vy = 0;
      }
      if (b.t > 0.8) go("wait", { nudges: b.d.nudges || 0 });
    },
    wait(it) {
      const b = brain;
      it.pose = "sit"; it.neck = 1.12; it.pitch = -0.1;
      it.look = watching(4) ? ptr : { x: dog.x + dog.face * 60 * S, y: G - 120 * S };
      it.tailUp = -0.05; it.wag = 0.75; it.wagF = 2.8; it.perk = 0.6; it.brow = 1;
      if (b.t > 7.5) {
        if ((b.d.nudges || 0) < 2 && ball.rest && Math.abs(ball.x - dog.x) < 120 * S) go("nudge", { nudges: (b.d.nudges || 0) + 1 });
        else go("idle");
      }
    },
    nudge(it) {
      const b = brain;
      const { tx } = reachFor(ball.x, 20);
      it.tx = tx; it.speed = 20; it.back = true; it.arrive = 2;
      it.mouth = { x: ball.x - dog.face * ball.r * 0.6, y: ball.y }; it.pitch = 0.95; it.jaw = 0;
      it.tailUp = 0.7; it.wag = 0.6; it.wagF = 2.5;
      const m = world(MOUTH_W);
      if (b.t > 0.3 && Math.hypot(m.x - ball.x, m.y - ball.y) < ball.r + 2.2 * S) {
        launch(dog.face * rand(45, 80) * S, -rand(20, 50) * S);
        go("drop", { nudges: b.d.nudges });
        brain.t = 0.6;
      }
      if (b.t > 5) go("idle");
    },
    selfplay(it) {
      const b = brain;
      if (ball.held) return go("grab", { self: true });
      const { tx } = reachFor(ball.x);
      it.tx = tx; it.speed = 45; it.arrive = 2; it.back = true;
      it.look = ball; it.tailUp = 0.7; it.wag = 0.55; it.wagF = 2.6;
      const m = world(MOUTH_W);
      if (Math.abs(ball.x - m.x) < 40 * S) { it.mouth = { x: ball.x, y: ball.y }; it.pitch = 1; it.jaw = 0.55; }
      if (!ball.rest || b.t > 10) go("idle");
    },
    toss(it) {
      const b = brain;
      it.locked = true;
      it.neck = keys(b.t, [[0, 0.9], [0.25, 0.5], [0.42, 1.35]]);
      it.pitch = keys(b.t, [[0, 0], [0.25, 0.55], [0.42, -0.75]]);
      it.tailUp = 0.9; it.wag = 0.8; it.wagF = 3.4;
      if (ball.held && b.t > 0.36) launch(dog.face * rand(110, 190) * S, -rand(190, 260) * S);
      if (b.t > 0.6) go("chase", { delay: 0.12 });
    },
    shake(it) {
      const b = brain;
      it.shake = Math.sin(Math.PI * clamp(b.t / 1.1, 0, 1));
      it.locked = true; it.neck = 0.9; it.eyes = 0.3; it.wag = 0.9; it.wagF = 5; it.tailUp = 0.3;
      if (b.t > 1.2) go("idle", { dur: rand(1, 3) });
    },
    zoomies(it) {
      const b = brain;
      b.d.laps ??= 2 + Math.floor(Math.random() * 2);
      b.d.tx ??= dog.face > 0 ? xmax() - 20 * S : xmin() + 20 * S;
      it.tx = b.d.tx; it.speed = ZOOM; it.arrive = 10;
      it.tuck = 1; it.tailUp = -0.3; it.wag = 0.15; it.perk = -0.5; it.jaw = 0.35;
      if (b.arrived || Math.abs(dog.x - b.d.tx) < 14 * S) {
        if (--b.d.laps <= 0) { dog.heat = 1; go("lie", { dur: rand(4, 7) }); return; }
        b.d.tx = b.d.tx > W / 2 ? xmin() + rand(20, 70) * S : xmax() - rand(20, 70) * S;
      }
    },
    pet(it) {
      const b = brain;
      const pose = { sit: "sit", wait: "sit", lie: "lie" }[b.prev] || "stand";
      it.pose = pose; it.locked = true;
      it.neck = pose === "lie" ? 0.95 : 1.15; it.pitch = -0.3;
      it.look = ptr; it.lookW = 0.4;
      it.squint = 0.75; it.wag = 0.85; it.wagF = 3.2; it.tailUp = pose === "stand" ? 0.6 : -0.05; it.perk = -0.2;
      b.d.heart ??= 0.4;
      if (b.t > b.d.heart) { b.d.heart = b.t + rand(0.7, 1.2); spawnHeart(); }
      if (!ptr.over && now - ptr.offAt > 0.5) go(["sit", "lie", "wait"].includes(b.prev) ? b.prev : "idle", { dur: rand(1, 3) });
    },
  };

  // What the person did: threw the ball, or clicked the dog.
  function throwBall(x) {
    let from = ball.held ? world(MOUTH_W) : { x: ball.x, y: ball.y };
    ball.x = from.x; ball.y = Math.min(from.y, G - ball.r);
    const dx = clamp(x, ball.r + 4, W - ball.r - 4) - ball.x;
    const T = clamp(0.42 + Math.abs(dx) / 1100, 0.45, 1.05);
    launch(dx / T, (G - ball.r - ball.y - 0.5 * grav() * T * T) / T);
    lastPlay = now;
    const s = brain.s;
    if (["sleep", "lie", "sit", "wait", "flop"].includes(s)) go("getup", { then: "chase" });
    else if (["idle", "wander", "sniff", "pet"].includes(s) && Math.random() < 0.45) go("bow", { then: "chase", dur: rand(0.45, 0.7) });
    else if (s !== "chase") go("chase", { delay: rand(0.1, 0.25) });
  }
  function boop() {
    lastPlay = now;
    if (ball.held) { ball.held = false; ball.rest = false; ball.vx = ball.vy = 0; }
    if (brain.s === "sleep") go("stretch");
    else if (brain.s !== "zoomies") go("zoomies");
  }

  // ---- particles: dust, z's and hearts ----

  function dust(x, size) { fx.push({ k: "dust", x, y: G, born: now, life: 0.5, size }); }
  function spawnZ() {
    const h = world(dog.head);
    fx.push({ k: "z", x: h.x + dog.face * 4 * S, y: h.y - 6 * S, born: now, life: 2.4, size: rand(0.8, 1.1) });
  }
  function spawnHeart() {
    const h = world(dog.head);
    fx.push({ k: "heart", x: h.x + rand(-4, 8) * dog.face * S, y: h.y - 10 * S, born: now, life: 1.4, size: rand(0.8, 1.1) });
  }

  // ---- moving the body ----

  function locomote(it, dt) {
    const d = dog;
    let want = 0, face = it.face || d.face;
    let arrived = false;
    if (it.tx != null) {
      const dx = (clamp(it.tx, xmin(), xmax()) - d.x) / S;
      if (Math.abs(dx) > it.arrive) {
        const dir = Math.sign(dx);
        // slow down in time to stop on the spot, allowing for the moment it takes to react
        const slow = Math.sqrt(2 * DECEL * 0.5 * Math.max(0, Math.abs(dx) - it.arrive * 0.5 - Math.abs(d.v) * 0.12));
        if (dir === d.face) want = dir * Math.min(it.speed, slow);
        else if (Math.abs(dx) < (it.back ? 22 : 6)) want = dir * Math.min(16, slow); // a few steps back instead of turning around
        else face = dir;
      } else arrived = Math.abs(d.v) < 12;
    }
    // brake for the edges of the yard the same way, instead of running into them
    const room = (want > 0 ? xmax() - d.x : d.x - xmin()) / S;
    const cap = Math.sqrt(2 * DECEL * 0.5 * Math.max(0, room - Math.abs(d.v) * 0.12));
    want = clamp(want, -cap, cap);
    if (!standing()) want = 0; // get up first
    if (face !== d.face && !d.turn) {
      if (Math.abs(d.v) < 8 && standing()) d.turn = 1e-6;
      want = 0;
    }
    if (d.turn) {
      // an about-face, turning through facing the viewer
      d.turn = Math.min(1, d.turn + dt / 0.34);
      want = 0;
      if (d.turn >= 1) {
        // done: the mirror image takes over, every paw staying where it was drawn
        d.turn = 0; d.face = -d.face;
        for (const l of d.legs) l.x = 2 * d.x - l.x;
      }
    }
    // speed follows what's wanted through smoothly changing acceleration, so starts and stops ease in and out
    const lim = Math.abs(want) > Math.abs(d.v) && Math.sign(want) === Math.sign(d.v || want) ? ACCEL : DECEL;
    d.a = toward(d.a, clamp((want - d.v) * 5, -lim, lim), dt, 0.1);
    d.v += d.a * dt;
    if (!want && Math.abs(d.v) < 0.6 && Math.abs(d.a) < 6) d.v = d.a = 0;
    d.acc = d.a * d.face;
    d.x += d.v * S * dt;
    if (d.x < xmin() || d.x > xmax()) { d.x = clamp(d.x, xmin(), xmax()); d.v = d.a = 0; }
    return arrived;
  }

  // shoulder and hip joints and the two halves of the torso
  let F, R, Mid, bodyFrame;
  function torso(it, dt) {
    const d = dog, ph = d.phase, speed = Math.abs(d.v);
    // Running, the body bounces up once a stride, stretches out in the air and gathers again as the
    // feet come under it, and rocks a little; walking, it rises and dips gently over each step.
    const r = clamp(speed / RUN, 0, 1), walk = (1 - ease(d.runW)) * clamp(speed / 30, 0, 1);
    const bob = -r * 2.6 * (0.5 + 0.5 * Math.cos(TAU * (ph - 0.3)));
    const pitch = r * 0.07 * Math.sin(TAU * (ph + 0.2));
    const stretch = r * 0.08 * Math.sin(TAU * (ph - 0.05)) * SH_X;
    let fy = bob + walk * 0.45 * Math.cos(TAU * 2 * (ph - 0.1)) + pitch * SH_X;
    let hy = bob + walk * 0.45 * Math.cos(TAU * 2 * (ph - 0.35)) - pitch * SH_X;
    // braking sits back on the haunches; pushing off lifts the front
    const brake = clamp(-d.acc / DECEL, 0, 1), push = clamp(d.acc / ACCEL, 0, 1);
    hy += brake * 2.2; fy -= push * 0.8;
    // a little crouch while pivoting around
    const pivot = d.turn ? Math.sin(Math.PI * d.turn) : 0;
    fy += pivot * 1.2; hy += pivot * 1.4;
    // reaching low for the ball
    springTo(d, "dipF", it.dip * 3.5, dt, 13);
    fy += d.dipF;
    // a full-body shake
    d.shake = toward(d.shake, it.shake, dt, 0.06);
    d.shakeT += dt;
    const sh = d.shake * Math.sin(TAU * 5.5 * d.shakeT);
    fy += sh * 0.5; hy -= sh * 0.4;
    d.lean = d.shake * 0.9 * Math.sin(TAU * 5.5 * d.shakeT + 1.3);

    const lowF = clamp((d.sh - POSES.stand.sh) / (POSES.lie.sh - POSES.stand.sh), 0, 1);
    const lowH = clamp((d.hp - POSES.stand.hp) / (POSES.lie.hp - POSES.stand.hp), 0, 1);
    const sy = d.sh + fy, hpy = d.hp + hy;
    const sx = SH_X - 3 * lowH * (1 - lowF) + d.lean;
    const dy = clamp(sy - hpy, -TORSO * 0.9, TORSO * 0.9);
    const hx = sx - Math.sqrt(TORSO * TORSO - dy * dy);
    const a = Math.atan2(dy, sx - hx);
    const M = at({ x: (sx + hx) / 2, y: (sy + hpy) / 2, a }, 0, -6.5);
    // stretching pulls the two halves of the torso apart along the spine
    F = { x: M.x + Math.cos(a) * stretch, y: M.y + Math.sin(a) * stretch, a };
    R = { x: M.x - Math.cos(a) * stretch, y: M.y - Math.sin(a) * stretch, a };
    Mid = M;
    bodyFrame = { lowF, lowH, sx, hx, sy, hpy };
  }

  // The paws. Moving, each follows the stride: on the ground it stays put while the body passes over it,
  // then it lifts and swings forward to land half a stride ahead. Standing, a paw that has ended up out of
  // place steps back under the dog.
  let MOUTH_W = { x: 0, y: 0 };
  function legs(dt) {
    const d = dog;
    const speed = Math.abs(d.v), vf = d.v * d.face;
    // strides get longer, and each foot spends less of one on the ground, as the dog speeds up; the
    // phase advances with the distance covered, so feet on the ground stay put
    const r = clamp(speed / RUN, 0, 1);
    const reach = 1.5 + 9 * (1 - Math.exp(-speed / 45));
    const duty = 0.65 - 0.3 * clamp(speed / 250, 0, 1);
    const lift = (1.5 + 5.5 * r) * clamp(speed / 10, 0, 1);
    const prev = d.phase;
    d.phase = wrap(d.phase + (vf * dt * duty) / (2 * reach));
    if (r > 0.5 && vf > 0 && d.phase < prev) dust(d.x - d.face * 16 * S, 0.6 + r * 0.4);
    const mv = clamp((speed - 2) / 10, 0, 1); // how much the stride, rather than the pose, shapes the legs
    const { lowF, lowH, sx, hx } = bodyFrame;

    // breaking into a run (or dropping back to a walk) crossfades between the two footfalls over a moment
    d.runs = speed > 75 || (d.runs && speed > 50);
    d.runW = toward(d.runW, d.runs ? 1 : 0, dt, 0.12);
    const run = ease(d.runW);
    // stepping off eases the paws from where they stood into the stride; stopping sets them down
    const going = speed > 2 && !d.turn, stopped = d.going && !going;
    d.gaitW = going && d.going ? Math.min(1, d.gaitW + dt / 0.18) : 0;
    d.going = going;

    // standing, one leg of each pair at a time may step, the one furthest out of place first
    const swinging = { true: false, false: false };
    for (const l of d.legs) if (!l.planted) swinging[l.front] = true;
    const order = d.legs.slice().sort((p, q) => Math.abs(q.err || 0) - Math.abs(p.err || 0));

    for (const l of order) {
      const rootX = (l.front ? sx : hx) + (l.near ? 0 : FAR.x);
      const restX = rootX + REST_OFF[l.i] + (l.front ? lerp(0, 12.5, lowF) : lerp(0, 7, lowH));
      const lx = (l.x - d.x) / (d.face * S);
      l.err = l.planted ? lx - restX : 0;
      if (!d.ready) { l.x = d.x + restX * d.face * S; l.y = PAW_Y; continue; }
      // the angle of the pastern (front) or rear pastern (hind) in this pose, from straight down, positive forward
      const poseA = l.front ? lerp(0.18, 1.45, lowF) : lerp(0.08, 1.5, lowH);

      if (going) {
        // where the paw is in a footfall pattern, and the angle of its pastern there: the front paw folds
        // up under the wrist through the swing, the hind paw reaches forward
        const base = restX + (l.front ? 2 * r : 0);
        const foot = (off) => {
          const u = wrap(d.phase + off);
          if (u < duty) return { x: base + reach * (1 - (2 * u) / duty), y: PAW_Y, k: 0, a: l.front ? 0.2 : 0.15 };
          const k = (u - duty) / (1 - duty), fold = l.front && k < 0.75 ? Math.sin((Math.PI * k) / 0.75) : 0;
          return {
            x: base - reach * Math.cos(Math.PI * k), y: PAW_Y - lift * Math.sin(Math.PI * k), k,
            a: l.front ? 0.2 - 1.35 * fold : 0.15 + 0.6 * Math.sin(Math.PI * k),
          };
        };
        const fw = foot(WALK_OFF[l.i]), fr = foot(RUN_OFF[l.i]), main = run < 0.5 ? fw : fr;
        let ax = lerp(fw.x, fr.x, run), ay = lerp(fw.y, fr.y, run);
        if (d.gaitW < 1) {
          l.anchor ??= { x: l.x, y: l.y };
          const w = ease(d.gaitW);
          ax = lerp((l.anchor.x - d.x) / (d.face * S), ax, w); ay = lerp(l.anchor.y, ay, w);
        } else l.anchor = null;
        l.planted = main.k === 0; l.free = false; l.k = main.k; l.toe = 0;
        l.x = d.x + ax * d.face * S; l.y = ay;
        l.distal = toward(l.distal, lerp(poseA, lerp(fw.a, fr.a, run), mv), dt, 0.03);
      } else {
        l.anchor = null;
        if (stopped) {
          // set down where they are; a paw still in the air finishes its step
          if (l.y < PAW_Y - 0.2) { l.planted = false; l.k = 0; l.fromRel = lx; l.fromY = l.y; }
          else { l.planted = true; l.y = PAW_Y; l.landed = now; }
        }
        if (l.planted && !d.turn && !swinging[l.front] && Math.abs(l.err) > 2.2 && now - l.landed > 0.12) {
          l.planted = false; l.k = 0; l.fromRel = lx; l.fromY = l.y;
          swinging[l.front] = true;
        }
        if (!l.planted) {
          l.k = Math.min(1, l.k + dt / 0.19);
          const k = l.k, h = 1.6 + Math.min(3, Math.abs(restX - l.fromRel) * 0.2);
          l.x = d.x + lerp(l.fromRel, restX, ease(k)) * d.face * S;
          l.y = lerp(l.fromY, PAW_Y, ease(k)) - h * Math.pow(Math.sin(Math.PI * k), 1.4);
          if (k >= 1) { l.planted = true; l.landed = now; l.y = PAW_Y; }
        }
        l.toe = 0;
        const a = l.planted ? poseA : poseA + (l.front ? -0.9 : -0.3) * Math.sin(Math.PI * l.k);
        l.distal = toward(l.distal, a, dt, 0.03);
      }

      // the shoulder blade swings with the front leg
      if (l.front) l.scap = toward(l.scap, clamp((lx - restX) * 0.16, -3, 3), dt, 0.05);
    }
    d.ready = true;
  }

  function head(it, dt) {
    const d = dog, hd = d.head;
    const N = at(F, 11, 0.5);
    if (!d.nlp) d.nlp = { ...N };
    d.nlp.y = toward(d.nlp.y, N.y, dt, 0.2);
    // the neck soaks up most of the bounce so the head stays steady
    const base = { x: N.x, y: d.nlp.y + (N.y - d.nlp.y) * 0.5 };
    let al = it.neck, p = it.pitch;
    // running carries the head lower and further forward, nodding with the stride
    const r = clamp(Math.abs(d.v) / RUN, 0, 1);
    if (!it.locked) {
      const sp = clamp(Math.abs(d.v) / 120, 0, 1);
      al = lerp(al, lerp(0.85, 0.4, r), sp);
      p = lerp(p, lerp(0.1, 0.25, r), sp);
    }
    p += r * 0.06 * Math.sin(TAU * (d.phase + 0.45));
    // looking at things
    if (it.look && !it.mouth) {
      const q = local(it.look.x, it.look.y);
      const dx = q.x - hd.x, dy = q.y - hd.y;
      if (dx > 4) {
        const aim = clamp(Math.atan2(dy, dx), -0.75, 0.85);
        d.lookAim = toward(d.lookAim, aim, dt, 0.25);
        p = lerp(p, d.lookAim, it.lookW * (it.locked ? 0.5 : 0.8));
        al -= d.lookAim * 0.3;
      }
    }
    // the pupils follow whatever it's looking at, even behind
    const tgt = it.mouth || it.look;
    if (tgt) {
      const q = local(tgt.x, tgt.y), e = rot(5.6 * HS, -2.5 * HS, hd.p);
      const vx = q.x - hd.x - e.x, vy = q.y - hd.y - e.y, l = Math.hypot(vx, vy) || 1;
      const v = rot(vx / l, vy / l, -hd.p);
      d.pupil.x = toward(d.pupil.x, v.x * 0.5, dt, 0.06);
      d.pupil.y = toward(d.pupil.y, v.y * 0.35, dt, 0.06);
    } else {
      d.pupil.x = toward(d.pupil.x, 0.15, dt, 0.2);
      d.pupil.y = toward(d.pupil.y, 0, dt, 0.2);
    }
    d.pupil.x = clamp(d.pupil.x, -0.55, 0.55);
    d.pupil.y = clamp(d.pupil.y, -0.4, 0.4);

    let tx = base.x + NECK * Math.cos(al), ty = base.y - NECK * Math.sin(al);
    // reaching for something with the mouth eases in and out rather than snapping to it
    if (it.mouth) d.reach = { x: it.mouth.x, y: it.mouth.y, p };
    d.reachW = toward(d.reachW || 0, it.mouth ? 1 : 0, dt, 0.1);
    if (d.reach && d.reachW > 0.001) {
      const m = local(d.reach.x, d.reach.y), o = rot(MOUTH.x, MOUTH.y, d.reach.p);
      let mx = m.x - o.x, my = m.y - o.y;
      const dx = mx - N.x, dy = my - N.y, len = Math.hypot(dx, dy) || 1, lim = clamp(len, NECK * 0.6, NECK * 1.55);
      mx = N.x + (dx / len) * lim; my = N.y + (dy / len) * lim;
      const w = ease(d.reachW);
      tx = lerp(tx, mx, w); ty = lerp(ty, my, w); p = lerp(p, d.reach.p, w);
    }
    const k = lerp(240, 520, d.reachW || 0);
    // pitch wobble from a shake
    p += d.shake * 0.3 * Math.sin(TAU * 6.2 * d.shakeT + 2);
    const c = 2 * 0.82 * Math.sqrt(k);
    hd.vx += (k * (tx - hd.x) - c * hd.vx) * dt;
    hd.vy += (k * (ty - hd.y) - c * hd.vy) * dt;
    hd.x += hd.vx * dt; hd.y += hd.vy * dt;
    hd.y = Math.min(hd.y, -4.8);
    const kp = 260, cp = 2 * 0.85 * Math.sqrt(kp);
    hd.vp += (kp * (p - hd.p) - cp * hd.vp) * dt;
    hd.p += hd.vp * dt;
    MOUTH_W = at({ x: hd.x, y: hd.y, a: hd.p }, MOUTH.x, MOUTH.y);
  }

  // ears, tail and tag
  function springs(it, dt) {
    const d = dog, hd = d.head, H = { x: hd.x, y: hd.y, a: hd.p };
    const n = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / n;
    d.perk = toward(d.perk, it.perk, dt, 0.15);

    const ears = [
      { e: d.ears[0], piv: earPivot(H, 0), k: 130 },
      { e: d.ears[1], piv: earPivot(H, 1), k: 110 },
    ];
    // they swing in the dog's own frame, lagging when it speeds up or slows down, and running blows them back
    const fa = d.a * d.face, air = d.v * d.face;
    for (const { e, piv, k } of ears) {
      const dir = rot(-0.28 + d.perk * 0.45, 1, hd.p);
      const Rt = { x: piv.x + dir.x * EAR, y: piv.y + dir.y * EAR };
      if (!e.init) { e.x = Rt.x; e.y = Rt.y; e.vx = e.vy = 0; e.init = true; }
      for (let i = 0; i < n; i++) earStep(e, piv, Rt, k, EAR, h, -fa - air * 1.6);
    }
    {
      const e = d.tag, piv = collarPoint(1);
      if (!e.init) { e.x = piv.x; e.y = piv.y + 2.2; e.vx = e.vy = 0; e.init = true; }
      for (let i = 0; i < n; i++) earStep(e, piv, { x: piv.x, y: piv.y + 2.2 }, 20, 2.2, h, -fa - air * 0.5);
    }

    // tail: wagged from the base, each segment following the one before it
    d.wag = toward(d.wag, it.wag, dt, 0.3);
    d.wagF = toward(d.wagF, it.wagF, dt, 0.3);
    d.tailUp = toward(d.tailUp, it.tailUp, dt, 0.35);
    d.tuck = toward(d.tuck, it.tuck, dt, 0.3);
    d.wagPhase += TAU * d.wagF * dt;
    const sp = clamp(Math.abs(d.v) / 200, 0, 1);
    const baseP = lerp(d.tailUp, 0.12, sp * (1 - d.tuck)) - d.tuck * 0.6 + 0.12 * d.wag * Math.sin(2 * d.wagPhase);
    const baseY = d.wag * Math.sin(d.wagPhase);
    // the tail lags behind the body's bounce
    const by = at(R, -17, 0).y;
    if (d.baseY == null) d.baseY = by;
    const vy = (by - d.baseY) / dt;
    d.ay = toward(d.ay || 0, clamp((vy - d.baseVy) / dt, -1500, 1500), dt, 0.06);
    const ay = d.ay;
    d.baseY = by; d.baseVy = vy;

    for (let s = 0; s < n; s++) {
      d.tail.forEach((g, i) => {
        const pp = i ? d.tail[i - 1].p : baseP, py = i ? d.tail[i - 1].y : baseY;
        // a gentle curl, and the tail's own weight pulling it down when it's held out level
        const curl = lerp(0.03, 0.07, clamp(d.tailUp, 0, 1)) - 0.09 * Math.cos(g.p + R.a) * (1 - sp * 0.7);
        const k = 300 - i * 28, c = 14;
        g.vp += (k * (pp + curl - g.p) - c * g.vp + ay * 0.008 * (i + 1) / TAIL_N) * h;
        g.vy += (k * (py - g.y) - c * g.vy) * h;
        g.p += g.vp * h; g.y += g.vy * h;
      });
    }
  }

  const earPivot = (H, far) => at(H, (far ? 0.6 : -0.4) * HS, (far ? -6 : -4.8) * HS - dog.perk * 0.6);

  function earStep(e, P, Rt, k, len, h, push) {
    e.vx += (k * (Rt.x - e.x) - 6 * e.vx + push) * h;
    e.vy += (k * (Rt.y - e.y) + 260 - 6 * e.vy) * h;
    e.x += e.vx * h; e.y += e.vy * h;
    const dx = e.x - P.x, dy = e.y - P.y, l = Math.hypot(dx, dy) || 1;
    e.x = P.x + (dx / l) * len; e.y = P.y + (dy / l) * len;
    const vr = (e.vx * dx + e.vy * dy) / l;
    e.vx -= (vr * dx) / l; e.vy -= (vr * dy) / l;
  }

  // where the collar crosses the neck; side 1 is the throat
  function collarPoint(side) {
    const N = at(F, 11, 0.5), hd = dog.head;
    const c = { x: lerp(N.x, hd.x, 0.58), y: lerp(N.y, hd.y, 0.58) };
    const a = Math.atan2(hd.y - N.y, hd.x - N.x);
    const w = side * 4.2;
    return { x: c.x - Math.sin(a) * w, y: c.y + Math.cos(a) * w };
  }

  function faceUpdate(it, dt) {
    const d = dog;
    // panting when warm or excited, mouth shut when sleeping, sniffing or carrying
    d.heat = clamp(d.heat + dt * (clamp((Math.abs(d.v) - 150) / 150, 0, 1) * 0.08 - 0.011), 0, 1);
    const excited = ["wait", "bow", "pet", "carry"].includes(brain.s) && !ball.held;
    const pant = it.jaw < 0 && (d.heat > 0.12 || excited || brain.s === "zoomies");
    const rate = d.sleepy > 0.5 ? 0.22 : pant ? 2.6 + d.heat * 1.2 : 0.3;
    d.breath += TAU * rate * dt;
    let jaw = it.jaw >= 0 ? it.jaw : pant ? 0.26 + 0.07 * Math.sin(d.breath) : 0.02;
    if (ball.held) jaw = 0.3;
    d.jaw = toward(d.jaw, jaw, dt, 0.06);
    d.tongue = toward(d.tongue, pant && !ball.held ? 0.6 + d.heat * 0.5 : 0, dt, 0.15);
    // blinking
    if (now > d.blinkAt) { d.blinkT = now; d.blinkAt = now + (Math.random() < 0.2 ? 0.3 : rand(2, 6)); }
    const blink = now - d.blinkT < 0.14 ? Math.sin((Math.PI * (now - d.blinkT)) / 0.14) : 0;
    d.open = toward(d.open, Math.min(it.eyes, 1 - blink), dt, it.eyes < d.open ? 0.12 : 0.04);
    d.squint = toward(d.squint, it.squint, dt, 0.2);
    d.brow = toward(d.brow, it.brow, dt, 0.25);
    d.sniff = toward(d.sniff, 0, dt, 0.4);
    d.sleepy = toward(d.sleepy, brain.s === "sleep" ? 1 : 0, dt, 1);
  }

  function update(dt) {
    const d = dog;
    brain.t += dt;
    // being petted
    ptr.over = hitDog(ptr.x, ptr.y) && (ptr.touch ? ptr.press : now - ptr.at < 1.5);
    if (ptr.over) { ptr.overAt ||= now; } else { if (ptr.overAt) ptr.offAt = now; ptr.overAt = 0; }
    if (ptr.over && now - ptr.overAt > 0.25 && ["idle", "sit", "wait", "lie", "wander", "sniff"].includes(brain.s)) go("pet");

    const it = plan();
    STATES[brain.s](it, dt);
    brain.arrived = locomote(it, dt);
    if (brain.s === "pet" || brain.s === "chase") lastPlay = Math.max(lastPlay, now - 1);

    // pose: hips drop before shoulders when lying down, and shoulders rise first when getting up
    const pose = Math.abs(d.v) > 3 || d.turn ? POSES.stand : POSES[it.pose];
    springTo(d, "sh", pose.sh, dt, pose.sh < d.sh ? 11 : 7.5);
    springTo(d, "hp", pose.hp, dt, pose.hp < d.hp ? 6.5 : 10);

    torso(it, dt);
    legs(dt);
    head(it, dt);
    faceUpdate(it, dt);
    springs(it, dt);

    // the ball
    if (ball.held) {
      const m = world(MOUTH_W);
      ball.vx = (m.x - ball.x) / dt; ball.vy = (m.y - ball.y) / dt;
      ball.x = m.x; ball.y = m.y;
    } else {
      ball.acc += dt;
      while (ball.acc >= BALL_STEP) {
        ball.acc -= BALL_STEP;
        const hit = stepBall(ball, BALL_STEP);
        if (hit > 120 * S) dust(ball.x, 0.7);
      }
      const m = world(MOUTH_W);
      if ((brain.s === "chase" || brain.s === "selfplay") && brain.t > (brain.d.delay || 0) &&
          Math.hypot(m.x - ball.x, m.y - ball.y) < ball.r + 2.4 * S) {
        ball.held = true;
        go("grab", { self: brain.s === "selfplay" });
      }
    }
  }

  function hitDog(x, y) {
    if (!dog || !F) return false;
    const p = local(x, y);
    return p.x > -20 && p.x < dog.head.x + 13 && p.y < 2 && p.y > Math.min(dog.head.y - 7, Mid.y - 4);
  }

  // ---- drawing ----

  // A smooth closed curve through points (Catmull-Rom).
  function closed(pts) {
    const n = pts.length;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      ctx.bezierCurveTo(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y);
    }
    ctx.closePath();
  }

  // Two-bone IK: where the middle joint goes so bones a and b reach from root to target.
  // bend = 1 puts the joint behind the line (elbows), -1 in front (stifles).
  function ik(root, target, a, b, bend) {
    const dx = target.x - root.x, dy = target.y - root.y;
    const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 0.01, a + b - 0.01);
    const t = Math.atan2(dy, dx) + bend * Math.acos((a * a + d * d - b * b) / (2 * a * d));
    const j = { x: root.x + Math.cos(t) * a, y: root.y + Math.sin(t) * a };
    const u = Math.atan2(target.y - j.y, target.x - j.x);
    return [j, { x: j.x + Math.cos(u) * b, y: j.y + Math.sin(u) * b }];
  }

  // A tapered bone from p (width w1) to q (width w2), with rounded ends.
  function limb(p, q, w1, w2) {
    const a = Math.atan2(q.y - p.y, q.x - p.x), nx = -Math.sin(a) / 2, ny = Math.cos(a) / 2;
    ctx.beginPath();
    ctx.moveTo(p.x + nx * w1, p.y + ny * w1);
    ctx.lineTo(q.x + nx * w2, q.y + ny * w2);
    ctx.arc(q.x, q.y, w2 / 2, a + Math.PI / 2, a - Math.PI / 2, true);
    ctx.lineTo(p.x - nx * w1, p.y - ny * w1);
    ctx.arc(p.x, p.y, w1 / 2, a - Math.PI / 2, a + Math.PI / 2, true);
    ctx.fill();
  }

  const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return { x: x / l, y: y / l }; };
  // continues the current path in a smooth curve through pts
  function curveThrough(pts) {
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      ctx.bezierCurveTo(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y);
    }
  }
  const onGround = (p) => ({ x: p.x, y: Math.min(p.y, -0.4) });

  function paw(p, a, w) {
    // a: the distal bone's angle; the paw tips with it only a little, so it always reads as a foot
    const tx = Math.cos(a * 0.35), ty = -Math.sin(a * 0.35);
    ctx.beginPath();
    ctx.ellipse(p.x + tx * 1.1 * w, p.y + ty * 1.1 * w, 2.85 * w, 1.8 * w, Math.atan2(ty, tx), 0, TAU);
    ctx.fill();
  }

  function frontLeg(l, root, color, w) {
    const d = dog;
    const p = { x: (l.x - d.x) / (d.face * S), y: l.y };
    const a = l.distal, len = PASTERN;
    const wrist0 = { x: p.x - Math.sin(a) * len, y: p.y - Math.cos(a) * len };
    const [elbow, wrist] = ik(root, wrist0, 8.5, 11.5, 1);
    const end = { x: wrist.x + Math.sin(a) * len, y: wrist.y + Math.cos(a) * len };
    ctx.fillStyle = color;
    limb(root, elbow, 6.6 * w, 4.6 * w);
    // one smooth outline: down the front of the forearm and pastern, back up past the point of the elbow
    const f = unit(wrist.x - elbow.x, wrist.y - elbow.y), fn = { x: f.y, y: -f.x };
    const pa = unit(end.x - wrist.x, end.y - wrist.y), pn = { x: pa.y, y: -pa.x };
    const fo = (t, k) => ({ x: lerp(elbow.x, wrist.x, t) + fn.x * k * w, y: lerp(elbow.y, wrist.y, t) + fn.y * k * w });
    const po = (t, k) => ({ x: lerp(wrist.x, end.x, t) + pn.x * k * w, y: lerp(wrist.y, end.y, t) + pn.y * k * w });
    ctx.beginPath();
    closed([
      fo(0, 2.6), fo(0.5, 2.1), fo(0.93, 1.7), po(0.5, 1.5), po(1, 1.4),
      po(1, -1.4), po(0.45, -1.55), fo(0.95, -1.85), fo(0.55, -2), fo(0.1, -2.6),
      { x: elbow.x - f.x * 1.6 - fn.x * 2 * w, y: elbow.y - f.y * 1.6 - fn.y * 2 * w },
    ]);
    ctx.fill();
    paw(end, l.planted ? l.toe : a, w);
  }

  function backLeg(l, root, color, w, off) {
    const d = dog;
    const p = { x: (l.x - d.x) / (d.face * S), y: l.y };
    const a = l.distal, len = HOCK;
    const hock0 = { x: p.x - Math.sin(a) * len, y: p.y - Math.cos(a) * len };
    const [stifle, hock] = ik(root, hock0, 10.5, 11, -1);
    const end = { x: hock.x + Math.sin(a) * len, y: hock.y + Math.cos(a) * len };
    const r = (x, y) => { const q = onGround(at(R, x, y)); return { x: q.x + off.x, y: q.y + off.y }; };
    // points along the gaskin (k > 0 toward its front) and the rear pastern
    const ta = unit(hock.x - stifle.x, hock.y - stifle.y), tn = { x: ta.y, y: -ta.x };
    const ma = unit(end.x - hock.x, end.y - hock.y), mn = { x: ma.y, y: -ma.x };
    const to = (t, k) => ({ x: lerp(stifle.x, hock.x, t) + tn.x * k * w, y: lerp(stifle.y, hock.y, t) + tn.y * k * w });
    const mo = (t, k) => ({ x: lerp(hock.x, end.x, t) + mn.x * k * w, y: lerp(hock.y, end.y, t) + mn.y * k * w });
    // the thigh: one muscular mass from the croup and flank down over the stifle into the gaskin
    const thigh = [
      r(-7.5, 1.6), r(-5.5, 6.5), onGround({ x: stifle.x + 2.2 * w, y: stifle.y + 0.4 }),
      onGround(to(0.42, 1.6)), onGround(to(0.42, -2.2)),
      r(-17.4, 7.2), r(-17, 2.4), r(-13, 0.9),
    ];
    ctx.fillStyle = color;
    ctx.beginPath(); closed(thigh); ctx.fill();
    // the lower leg in one outline: the gaskin tapering to the hock, whose point juts back, then the rear pastern
    ctx.beginPath();
    closed([
      to(0, 2.5), to(0.55, 1.65), to(0.97, 1.25), mo(0.5, 1.25), mo(1, 1.3),
      mo(1, -1.3), mo(0.4, -1.35), { x: hock.x - tn.x * 1.5 * w - ta.x * 0.9, y: hock.y - tn.y * 1.5 * w - ta.y * 0.9 },
      to(0.6, -1.7), to(0.3, -2.6), to(0.02, -2.4),
    ].map(onGround));
    ctx.fill();
    paw(end, l.planted ? l.toe : a, w);
  }

  function legRoot(l) {
    const front = l.front;
    let r = front ? at(F, SH_X + l.scap * 0.6, 6.5 + Math.abs(l.scap) * 0.15) : at(R, -SH_X, 6.5);
    if (!l.near) r = { x: r.x + FAR.x, y: r.y + FAR.y };
    return r;
  }

  // the torso's outline: the front half moves with the chest, the back half with the hips
  function torsoPoints() {
    const b = 1 + 0.018 * Math.sin(dog.breath) * (dog.sleepy > 0.5 ? 2 : 1);
    const f = (x, y) => onGround(at(F, x, y > 3 ? y * b : y));
    const r = (x, y) => onGround(at(R, x, y));
    return [
      f(0, -0.7), f(6, -1.7), f(11.5, -1.1), f(16.6, 5.6), f(16, 11), f(10, 14.6), f(3.5, 14.8),
      r(-3.5, 12.4), r(-9, 10.2), r(-15.6, 7.2), r(-17.9, 1.7), r(-15.2, -1.5), r(-7, -0.7),
    ];
  }

  function tailPoints() {
    const d = dog, pts = [at(R, -16.8, 0.4)];
    const ra = R.a;
    let x = pts[0].x, y = pts[0].y, z = 0;
    for (const g of d.tail) {
      // the tail points back and up; yaw swings it toward or away from the viewer
      const dx = -Math.cos(g.p) * Math.cos(g.y), dy = -Math.sin(g.p), dz = Math.cos(g.p) * Math.sin(g.y);
      const v = rot(dx, dy, ra);
      x += v.x * TAIL_SEG; y += v.y * TAIL_SEG; z += dz;
      pts.push({ x, y: Math.min(y, -0.9) });
    }
    return { pts, z: z / d.tail.length };
  }

  function drawTail(c) {
    const { pts } = tailPoints();
    const n = pts.length, top = [], bottom = [];
    for (let i = 0; i < n; i++) {
      const q = pts[Math.min(n - 1, i + 1)], o = pts[Math.max(0, i - 1)], t = i / (n - 1);
      const a = Math.atan2(q.y - o.y, q.x - o.x);
      let nx = -Math.sin(a), ny = Math.cos(a);
      if (ny < 0) { nx = -nx; ny = -ny; } // toward the ground
      const up = lerp(1.8, 0.5, t), down = lerp(1.8, 0.6, t) + 1.2 * Math.sin(Math.PI * Math.min(1, t * 1.1));
      top.push({ x: pts[i].x - nx * up, y: pts[i].y - ny * up });
      bottom.push(onGround({ x: pts[i].x + nx * down, y: pts[i].y + ny * down }));
    }
    const tip = pts[n - 1], dir = unit(tip.x - pts[n - 2].x, tip.y - pts[n - 2].y);
    ctx.fillStyle = c.coat;
    ctx.beginPath();
    ctx.moveTo(top[0].x, top[0].y);
    curveThrough(top);
    ctx.quadraticCurveTo(tip.x + dir.x * 1.8, tip.y + dir.y * 1.8, bottom[n - 1].x, bottom[n - 1].y);
    curveThrough(bottom.reverse());
    ctx.closePath();
    ctx.fill();
  }

  function drawEar(tip, pivot, color, w) {
    ctx.save();
    ctx.translate(pivot.x, pivot.y);
    ctx.rotate(Math.atan2(-(tip.x - pivot.x), tip.y - pivot.y));
    ctx.scale(HS, HS);
    ctx.fillStyle = color;
    // broad at the top, hanging to a rounded tip, the front edge lying close to the cheek
    ctx.beginPath();
    ctx.moveTo(-2.9 * w, -0.4);
    ctx.bezierCurveTo(-4 * w, 2.8, -3.3 * w, 7.2, -1.2 * w, 9.6);
    ctx.quadraticCurveTo(0.6, 10.7, 2.2 * w, 9);
    ctx.bezierCurveTo(3.3 * w, 6.6, 3.2 * w, 2.6, 2.5 * w, -0.5);
    ctx.quadraticCurveTo(-0.2, -1.6, -2.9 * w, -0.4);
    ctx.fill();
    // the fold where the ear leather turns over at the top
    ctx.strokeStyle = "rgba(0,0,0,0.12)";
    ctx.lineWidth = 0.5;
    ctx.beginPath(); ctx.moveTo(-1.8 * w, 0.9); ctx.quadraticCurveTo(0.2, 1.8, 2 * w, 0.6); ctx.stroke();
    ctx.restore();
  }

  // A panting tongue: lying on the floor of the mouth, curling over the front teeth
  // and hanging down past the chin. hang turns the hanging part toward straight down.
  function drawTongue(out, hang) {
    const o = out * (1 + 0.12 * Math.sin(dog.breath)), sw = Math.sin(dog.breath) * 0.3;
    const p = (x, y) => { const q = rot(x - 10.4, y - 0.6, hang * 0.85); return { x: 10.4 + q.x, y: 0.6 + q.y }; };
    const front = p(11.5 + o * 0.2, 1 + o * 3.2 + sw), tip = p(11.3 + o * 0.2, 2.1 + o * 4 + sw);
    const back = p(9.8, 1.9 + o * 3.6 + sw), chin = p(9.7, 1 + o * 1.2);
    ctx.fillStyle = "#e3727f";
    ctx.beginPath();
    ctx.moveTo(2.5, -0.5);
    ctx.lineTo(9, -0.75);
    ctx.quadraticCurveTo(11.2, -0.8, 11.4, 0.9);
    ctx.lineTo(front.x, front.y);
    ctx.quadraticCurveTo(tip.x, tip.y, back.x, back.y);
    ctx.lineTo(chin.x, chin.y);
    ctx.quadraticCurveTo(9.5, 0.2, 7.5, 0.1);
    ctx.lineTo(2.5, 0.1);
    ctx.closePath();
    ctx.fill();
    // the groove down the middle, and a little shine
    const mid = p(10.6 + o * 0.1, 1.6 + o * 3.4 + sw);
    ctx.strokeStyle = "rgba(160,50,70,0.45)";
    ctx.lineWidth = 0.35;
    ctx.beginPath(); ctx.moveTo(6, -0.3); ctx.quadraticCurveTo(10.6, -0.4, mid.x, mid.y); ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,0.3)";
    ctx.beginPath(); ctx.moveTo(8.5, -0.55); ctx.quadraticCurveTo(10.6, -0.6, 10.9, 0.6); ctx.stroke();
  }

  function drawHead(c) {
    const d = dog, hd = d.head;
    const H = { x: hd.x, y: hd.y, a: hd.p };
    // far ear, mostly hidden behind the head
    drawEar(d.ears[1], earPivot(H, 1), c.far, 0.95);

    ctx.save();
    ctx.translate(hd.x, hd.y);
    ctx.rotate(hd.p);
    ctx.scale(HS, HS);

    // the inside of the mouth, then the lower jaw hinged below the eye
    const jaw = d.jaw;
    const chin = rot(9.8, 0.4, jaw);
    ctx.fillStyle = "#4a2128";
    ctx.beginPath();
    ctx.moveTo(4.6, 3.2);
    ctx.lineTo(14.8, 2.8);
    ctx.lineTo(5.2 + chin.x, 3.6 + chin.y);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.translate(5.2, 3.6);
    ctx.rotate(jaw);
    ctx.fillStyle = c.coat;
    ctx.beginPath();
    ctx.moveTo(-1.5, -0.4);
    ctx.quadraticCurveTo(4, -0.6, 9.2, 0);
    ctx.quadraticCurveTo(10.4, 0.4, 9.8, 1.8);
    ctx.quadraticCurveTo(5.5, 3.4, -1.2, 2.6);
    ctx.closePath();
    ctx.fill();
    if (d.tongue > 0.02) drawTongue(d.tongue, -(hd.p + jaw));
    ctx.restore();

    // the ball, held between the jaws
    if (ball.held) {
      ctx.save();
      ctx.translate(MOUTH.x / HS - 0.4, MOUTH.y / HS - 0.2);
      ballShape(ball.r / S / HS, 0, ball.spin);
      ctx.restore();
    }

    // skull, cheek, and a broad muzzle below a gentle stop
    ctx.fillStyle = c.coat;
    ctx.beginPath(); ctx.ellipse(-0.8, -0.9, 7, 6.5, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(2.6, 2.4, 5.6, 4.5, 0.1, 0, TAU); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(3.5, -5);
    ctx.quadraticCurveTo(6.2, -4.6, 7.4, -3.7);
    ctx.quadraticCurveTo(10.5, -3.3, 14.2, -2.9);
    ctx.quadraticCurveTo(16.2, -2.6, 16.3, -0.6);
    ctx.quadraticCurveTo(16.4, 1.6, 15.2, 2.6);
    ctx.quadraticCurveTo(13.5, 4.4, 10.5, 4.8);
    ctx.quadraticCurveTo(7.5, 5.2, 5.5, 4.6);
    ctx.lineTo(3, 5.2);
    ctx.closePath();
    ctx.fill();
    // lighter fur on the muzzle and brow
    ctx.fillStyle = c.muzzle;
    ctx.beginPath(); ctx.ellipse(11.6, 2.3, 3.8, 1.9, 0.06, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(5.3, -4.7 - d.brow * 0.5, 1.9, 0.95, -0.2 - d.brow * 0.15, 0, TAU); ctx.fill();
    // whisker spots
    ctx.fillStyle = c.lo;
    for (const [x, y] of [[10.6, 1.4], [11.8, 2.1], [12.9, 1.3]]) { ctx.beginPath(); ctx.arc(x, y, 0.22, 0, TAU); ctx.fill(); }
    // lip line back to the corner of the mouth
    ctx.strokeStyle = c.rim;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 0.4;
    ctx.beginPath(); ctx.moveTo(15, 2.8); ctx.quadraticCurveTo(10.5, 4.3, 6, 3.6); ctx.stroke();
    ctx.globalAlpha = 1;

    // nose, twitching while sniffing
    const sn = 1 + d.sniff * 0.08 * Math.sin(now * 38);
    ctx.fillStyle = "#231a17";
    ctx.beginPath(); ctx.ellipse(15.2, -1.2, 2.05 * sn, 1.7 * sn, 0.2, 0, TAU); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.3)";
    ctx.beginPath(); ctx.ellipse(14.7, -2.15, 0.9, 0.42, 0.15, 0, TAU); ctx.fill();

    // the eye: dark brown with a dark rim, a catchlight, and lids for blinking and squinting
    const ex = 5.6, ey = -2.5, rx = 1.95, ry = 1.7;
    ctx.save();
    ctx.beginPath(); ctx.ellipse(ex, ey, rx, ry, 0.1, 0, TAU);
    ctx.fillStyle = "#1c120c"; ctx.fill();
    ctx.clip();
    const px = ex + d.pupil.x, py = ey + d.pupil.y;
    ctx.fillStyle = "#4e2f17";
    ctx.beginPath(); ctx.arc(px, py, 1.4, 0, TAU); ctx.fill();
    ctx.fillStyle = "#0c0806";
    ctx.beginPath(); ctx.arc(px + 0.1, py, 0.9, 0, TAU); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    ctx.beginPath(); ctx.arc(px - 0.4, py - 0.6, 0.48, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(px + 0.55, py + 0.5, 0.18, 0, TAU); ctx.fill();
    // lids: the upper one always rests a little over the eye
    const upper = ey - ry + 2 * ry * Math.max(1 - d.open, 0.42 * d.squint, 0.1);
    const lower = ey + ry - 2 * ry * 0.3 * d.squint;
    ctx.fillStyle = c.coat;
    ctx.fillRect(ex - 3, upper - 4, 6, 4);
    ctx.fillRect(ex - 3, lower, 6, 4);
    ctx.strokeStyle = "#2a1a10";
    ctx.lineWidth = 0.45;
    ctx.beginPath(); ctx.moveTo(ex - 2.2, upper + 0.15); ctx.lineTo(ex + 2.2, upper - 0.1); ctx.stroke();
    ctx.restore();
    if (d.open < 0.35) {
      // asleep: a soft curve where the lids meet
      ctx.strokeStyle = "#2a1a10"; ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.moveTo(ex - 1.8, ey + 0.1); ctx.quadraticCurveTo(ex, ey + 1.1, ex + 1.9, ey - 0.1); ctx.stroke();
    } else if (d.squint > 0.3) {
      // happy: the lower lid pushed up into a smile
      ctx.strokeStyle = c.rim; ctx.globalAlpha = d.squint * 0.7; ctx.lineWidth = 0.4;
      ctx.beginPath(); ctx.moveTo(ex - 1.8, lower + 0.3); ctx.quadraticCurveTo(ex, lower - 0.5, ex + 1.8, lower + 0.2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // near ear on top, swinging on its spring
    drawEar(d.ears[0], earPivot(H, 0), c.ear, 1);
  }

  function drawNeck() {
    const hd = dog.head, H = { x: hd.x, y: hd.y, a: hd.p };
    const p1 = at(F, 5, -1.7), p2 = at(H, -5.5 * HS, -4 * HS), p3 = at(H, 1.5 * HS, 6.2 * HS), p4 = at(F, 16.4, 5.5);
    const m1 = at(F, 11.5, -4.5);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(lerp(m1.x, p2.x, 0.3), lerp(m1.y, p2.y, 0.3), p2.x, p2.y);
    ctx.lineTo(hd.x, hd.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.quadraticCurveTo(lerp(p3.x, p4.x, 0.5) + 1.5, lerp(p3.y, p4.y, 0.5), p4.x, p4.y);
    ctx.lineTo(at(F, 7, 6).x, at(F, 7, 6).y);
    ctx.closePath();
    ctx.fill();
  }

  function drawCollar(c) {
    const a = collarPoint(-1), b = collarPoint(1);
    ctx.strokeStyle = c.collar;
    ctx.lineWidth = 1.3;
    ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    const t = dog.tag;
    ctx.strokeStyle = "#b8902f"; ctx.lineWidth = 0.35;
    ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(t.x, t.y); ctx.stroke();
    ctx.fillStyle = "#e2ad2f";
    ctx.beginPath(); ctx.arc(t.x, t.y + 0.4, 1.15, 0, TAU); ctx.fill();
  }

  // The face seen head-on, for the moment in a turn when the dog looks straight out of the page.
  function drawFaceOn(c) {
    const d = dog;
    ctx.scale(HS, HS);
    ctx.fillStyle = c.ear;
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.ellipse(s * 6.3, 2, 2.6, 6.2, s * -0.22, 0, TAU); ctx.fill(); }
    ctx.fillStyle = c.coat;
    ctx.beginPath(); ctx.ellipse(0, -0.6, 6.4, 6.6, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 4.3, 4.1, 3.5, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = c.muzzle;
    ctx.beginPath(); ctx.ellipse(0, 5.2, 3.1, 2.3, 0, 0, TAU); ctx.fill();
    if (d.tongue > 0.05) {
      ctx.fillStyle = "#e3727f";
      ctx.beginPath(); ctx.ellipse(0, 7.4 + d.tongue, 1.5, 1.4 + d.tongue * 1.5, 0, 0, TAU); ctx.fill();
    }
    ctx.fillStyle = "#231a17";
    ctx.beginPath(); ctx.ellipse(0, 2.8, 1.9, 1.35, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = c.rim;
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.moveTo(0, 4.1); ctx.lineTo(0, 5.3);
    ctx.quadraticCurveTo(-1, 6.1, -2, 5.5);
    ctx.moveTo(0, 5.3); ctx.quadraticCurveTo(1, 6.1, 2, 5.5);
    ctx.stroke();
    for (const s of [-1, 1]) {
      ctx.fillStyle = "#1c120c";
      ctx.beginPath(); ctx.ellipse(s * 2.8, -1.4, 1.35, 1.5 * Math.max(0.12, d.open), 0, 0, TAU); ctx.fill();
      if (d.open > 0.4) {
        ctx.fillStyle = "rgba(255,255,255,0.9)";
        ctx.beginPath(); ctx.arc(s * 2.8 - 0.4, -1.9, 0.42, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = c.muzzle;
      ctx.beginPath(); ctx.ellipse(s * 2.7, -3.6 - d.brow * 0.4, 1.3, 0.6, 0, 0, TAU); ctx.fill();
    }
  }

  function drawDog(c) {
    const d = dog;
    // Turning around, the dog rotates through facing the viewer: lengths along its body shrink through
    // zero, the near and far legs swing apart into a pair, and the body shows its width.
    const e = ease(d.turn), cz = Math.cos(Math.PI * e), sz = Math.sin(Math.PI * e);
    const frame = (dx = 0) => ctx.setTransform(dpr * d.face * S * cz, 0, 0, dpr * S, dpr * (d.x + dx * S * d.face), dpr * G);
    // an unsquashed frame centered on a point along the body, for the parts seen face-on mid-turn
    const facing = (x, y = 0) => ctx.setTransform(dpr * S, 0, 0, dpr * S, dpr * (d.x + x * S * d.face * cz), dpr * (G + y * S));
    // legs keep their thickness when seen from the front: only their place along the body is squashed
    const lx = (cz >= 0 ? 1 : -1) * Math.max(Math.abs(cz), 0.5);
    const legFrame = (rootX, dx) => ctx.setTransform(dpr * d.face * S * lx, 0, 0, dpr * S, dpr * (d.x + d.face * S * (rootX * (cz - lx) + dx)), dpr * G);

    // soft shadow, fading when the body is up off the ground
    const cx = (bodyFrame.sx + bodyFrame.hx) / 2;
    const lift = clamp(-(bodyFrame.sy + bodyFrame.hpy) / 2 - 18, -12, 8);
    facing(cx);
    const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, 26);
    sh.addColorStop(0, `rgba(0,0,0,${0.2 - lift * 0.006})`);
    sh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.scale(Math.max(Math.abs(cz), 0.45), 0.13);
    ctx.fillStyle = sh;
    ctx.beginPath(); ctx.arc(0, 0, 26, 0, TAU); ctx.fill();
    // contact shadows under planted paws
    frame();
    ctx.fillStyle = "rgba(0,0,0,0.13)";
    for (const l of d.legs) {
      const x = (l.x - d.x) / (d.face * S), h = clamp(-l.y - 1.5, 0, 6);
      ctx.globalAlpha = 1 - h / 6;
      ctx.beginPath(); ctx.ellipse(x + 1, 0, 3.4, 0.7, 0, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";

    const tail = tailPoints();

    // far legs in shadow
    const [nh, nf, fh, ff] = d.legs;
    legFrame(bodyFrame.hx, 3.5 * sz);
    backLeg(fh, legRoot(fh), c.far, 0.9, FAR);
    legFrame(bodyFrame.sx, 3.5 * sz);
    frontLeg(ff, legRoot(ff), c.far, 0.9);
    frame();
    if (tail.z <= 0.15) drawTail(c);

    // body and near legs, lit from above, darker in the shade under the belly
    const g = ctx.createLinearGradient(0, Mid.y - 2, 0, 0);
    g.addColorStop(0, c.hi);
    g.addColorStop(0.3, c.coat);
    g.addColorStop(0.6, c.lo);
    g.addColorStop(1, c.coat);
    const pts = torsoPoints();
    ctx.fillStyle = g;
    drawNeck();
    ctx.fillStyle = g;
    ctx.beginPath(); closed(pts); ctx.fill();
    const front = sz * clamp((0.5 - Math.abs(cz)) / 0.2, 0, 1);
    if (front > 0.01) {
      // the chest and neck, seen from the front
      facing((bodyFrame.sx + bodyFrame.hx) / 2 + 1);
      ctx.beginPath(); ctx.ellipse(0, Mid.y + 7.5, 6.8 * front, 8.4, 0, 0, TAU); ctx.fill();
      const nx = (d.head.x - (bodyFrame.sx + bodyFrame.hx) / 2 - 1) * d.face * cz;
      ctx.beginPath(); ctx.ellipse(nx * 0.5, (Mid.y + d.head.y) / 2 + 1, 3.6 * front, (Mid.y - d.head.y) / 2 + 4, 0, 0, TAU); ctx.fill();
    }

    legFrame(bodyFrame.hx, -3.5 * sz);
    backLeg(nh, legRoot(nh), g, 1, { x: 0, y: 0 });
    legFrame(bodyFrame.sx, -3.5 * sz);
    frontLeg(nf, legRoot(nf), g, 1);

    frame();
    if (Math.abs(cz) > 0.42) {
      drawCollar(c);
      drawHead(c);
    } else {
      facing(d.head.x, d.head.y);
      drawFaceOn(c);
      frame();
    }
    if (tail.z > 0.15) drawTail(c);
  }

  function ballShape(r, squash, spin) {
    ctx.save();
    ctx.translate(0, r * 0.25 * squash);
    ctx.scale(1 + 0.25 * squash, 1 - 0.25 * squash);
    const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r);
    g.addColorStop(0, "#eef58a");
    g.addColorStop(1, "#b5c62a");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.clip();
    ctx.rotate(spin);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = Math.max(0.5, r * 0.18);
    ctx.beginPath(); ctx.arc(-r * 1.3, 0, r * 0.95, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(r * 1.3, 0, r * 0.95, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
    ctx.restore();
  }

  function drawBall(c) {
    if (ball.held) return;
    const b = ball;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // shadow, smaller and fainter the higher the ball is
    const k = Math.max(0.25, 1 - (G - b.y - b.r) / 110);
    ctx.fillStyle = c.ink;
    ctx.globalAlpha = 0.14 * k;
    ctx.beginPath(); ctx.ellipse(b.x, G, b.r * 1.3 * k, b.r * 0.35 * k, 0, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.translate(b.x, b.y);
    ballShape(b.r, b.squash, b.spin);
  }

  function drawFx(c) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fx = fx.filter((p) => now - p.born < p.life);
    for (const p of fx) {
      const age = (now - p.born) / p.life;
      if (p.k === "dust") {
        ctx.strokeStyle = c.soft;
        ctx.lineWidth = 1;
        ctx.globalAlpha = (1 - age) * 0.9;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(p.x + side * (2 + age * 7) * p.size * S, G - 1.5 - age * 3, (1 + age * 3) * p.size * S, 0, TAU);
          ctx.stroke();
        }
      } else if (p.k === "z") {
        ctx.fillStyle = c.ink;
        ctx.globalAlpha = Math.sin(Math.PI * age) * 0.55;
        ctx.font = `italic ${Math.round((7 + age * 6) * p.size * S)}px Georgia, serif`;
        ctx.fillText("z", p.x + Math.sin(age * 5) * 4 * S + age * 8 * S * dog.face, p.y - age * 26 * S);
      } else {
        const s = (2.2 + age * 1.2) * p.size * S, x = p.x + Math.sin(age * 6) * 3 * S, y = p.y - age * 22 * S;
        ctx.fillStyle = "#e46a80";
        ctx.globalAlpha = Math.sin(Math.PI * Math.min(1, age * 1.3)) * 0.85;
        ctx.beginPath();
        ctx.moveTo(x, y + s * 0.9);
        ctx.bezierCurveTo(x - s * 1.6, y - s * 0.2, x - s * 0.6, y - s * 1.3, x, y - s * 0.4);
        ctx.bezierCurveTo(x + s * 0.6, y - s * 1.3, x + s * 1.6, y - s * 0.2, x, y + s * 0.9);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  function line(x0, y0, x1, y1) {
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }

  function draw() {
    const c = pal;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // the ground, plus two faint lines below it
    ctx.strokeStyle = c.ink;
    ctx.lineWidth = 1.2;
    line(0, G, W, G);
    ctx.strokeStyle = c.soft;
    ctx.lineWidth = 1;
    line(W * 0.12, G + 12, W * 0.38, G + 12);
    line(W * 0.58, G + 22, W * 0.88, G + 22);

    const ballBehind = !ball.held && ball.y > G - 30 * S && Math.abs(ball.x - dog.x) < 20 * S;
    if (ballBehind) drawBall(c);
    drawDog(c);
    if (!ballBehind) drawBall(c);
    drawFx(c);
  }

  // ---- running it ----

  // runs only while the yard is on screen and the tab is visible
  let last = 0, raf = 0, onscreen = true, visible = !document.hidden;
  const running = () => onscreen && visible;
  function tick(t) {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 1 / 60);
    last = t; now += dt;
    update(dt);
    draw();
    if (running()) raf = requestAnimationFrame(tick);
  }
  function start() { if (!raf && running() && !still) { last = performance.now(); raf = requestAnimationFrame(tick); } }

  // with reduced motion: a dog lying beside its ball, settled into place and drawn once
  function settle() {
    go("lie", { dur: Infinity });
    for (let i = 0; i < 240; i++) { now += 1 / 60; update(1 / 60); }
    draw();
  }

  function setup() {
    resize();
    palette();
    const x = W * 0.3;
    dog = newDog(clamp(x, xmin(), xmax()));
    ball.r = 3.1 * S;
    Object.assign(ball, { x: clamp(dog.x + 46 * S, 10, W - 10), y: G - ball.r, rest: true, held: false });
    if (still) settle();
  }

  canvas.addEventListener("pointerdown", (e) => {
    toCanvas(e);
    ptr.press = true; ptr.pressAt = now;
  });
  window.addEventListener("pointerup", () => { ptr.press = false; });
  window.addEventListener("pointermove", toCanvas, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { ptr.at = -1e9; });
  canvas.addEventListener("click", (e) => {
    if (still) return;
    toCanvas(e);
    ptr.tapAt = now;
    // a long press on the dog is petting, not a click
    if (ptr.touch && now - ptr.pressAt > 0.4) return;
    if (hitDog(ptr.x, ptr.y)) boop();
    else throwBall(ptr.x);
  });
  canvas.addEventListener("pointermove", () => {
    canvas.style.cursor = hitDog(ptr.x, ptr.y) ? "grab" : "pointer";
  });
  window.addEventListener("resize", () => {
    // keep the dog and its ball in the same places relative to the yard's width
    const x = dog.x / W, bx = ball.x / W;
    resize();
    dog.x = clamp(x * W, xmin(), xmax());
    dog.ready = false;
    ball.r = 3.1 * S;
    ball.x = clamp(bx * W, 10, W - 10);
    if (ball.rest) ball.y = G - ball.r;
    if (still) settle();
  });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => { onscreen = e.isIntersecting; start(); }).observe(canvas);
  }
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; start(); });

  setup();
  start();
})();
