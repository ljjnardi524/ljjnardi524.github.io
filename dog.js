// Now and then a ball bounces across the page and a dog chases it down and brings it back.
// Click to throw the ball.
(function () {
  const canvas = document.getElementById("yard");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TAU = Math.PI * 2, DEG = 180 / Math.PI;
  const GRAVITY = 0.0011; // px per ms²
  const STEP = 8;         // ball physics runs in fixed 8ms steps

  let W = 0, H = 0, ground = 0, dpr = 1;
  let scene = null;  // the current throw: a ball and a dog after it
  let nextAt = 800;  // time of the next automatic throw
  let last = 0;
  let puffs = [];

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height; ground = H * 0.8;
    canvas.width = W * dpr; canvas.height = H * dpr;
  }

  function colors() {
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue(n).trim();
    return {
      ink: v("--text"), soft: v("--link-line"), collar: v("--accent"),
      coat: v("--dog"), light: v("--dog-light"), dark: v("--dog-dark"),
    };
  }

  // Coats, picked at random for each throw: [coat, chest and muzzle, ears and far legs].
  // null means the classic golden, which uses the page's light/dark colors.
  const COATS = [
    null,
    ["#b8653a", "#ecc9a6", "#8a4527"], // red
    ["#8f949c", "#e4e6e9", "#686d75"], // gray
    ["#e0c08f", "#f7ecd6", "#bf9a63"], // cream
    ["#6b4a35", "#c9a383", "#4a3022"], // chocolate
  ];

  // ---- the ball ----

  // Advances the ball one step. Returns true when it bounces hard enough to kick up dust.
  function stepBall(b) {
    if (b.held || b.resting) return false;
    let hit = false;
    if (!b.rolling) b.vy += GRAVITY * STEP;
    b.x += b.vx * STEP;
    b.y += b.vy * STEP;
    b.spin += (b.vx * STEP) / b.r;
    if (b.y >= ground - b.r) {
      b.y = ground - b.r;
      if (!b.rolling && b.vy > 0.06) {
        hit = b.vy > 0.15;
        b.squash = Math.min(1, b.vy * 3);
        b.vy *= -0.58;
        b.vx *= 0.86;
      } else {
        b.vy = 0;
        b.rolling = true;
      }
    }
    if (b.rolling) {
      b.vx *= Math.exp(-STEP / 700);
      if (Math.abs(b.vx) < 0.004) { b.vx = 0; b.resting = true; }
    }
    b.squash = Math.max(0, b.squash - STEP / 90);
    return hit;
  }

  // Where a ball would come to rest. Horizontal travel scales with vx, so one dry run sets the throw.
  function restingX(b) {
    const c = { ...b };
    for (let t = 0; t < 20000 && !c.resting; t += STEP) stepBall(c);
    return c.x;
  }

  function startThrow(now, atX) {
    const size = 0.9 + Math.random() * 0.3;
    const s = 1.1 * size;
    const dir = atX != null ? (atX > W / 2 ? 1 : -1) : Math.random() < 0.5 ? -1 : 1;
    const f = 0.45 + Math.random() * 0.35;
    const target = atX != null ? atX : dir > 0 ? W * f : W * (1 - f);
    const r = 4.2 * s;
    const ball = {
      x: dir > 0 ? -r : W + r, y: ground - Math.min(H * 0.55, 95),
      vx: dir, vy: -0.12 - Math.random() * 0.1,
      r, spin: 0, squash: 0, rolling: false, resting: false, held: false, acc: 0,
    };
    ball.vx = (dir * Math.abs(target - ball.x)) / Math.abs(restingX(ball) - ball.x);
    const coat = COATS[Math.floor(Math.random() * COATS.length)];
    scene = {
      dir, ball,
      dog: {
        x: dir > 0 ? -45 * s : W + 45 * s, v: 0, s,
        face: dir, heading: dir, // which way it looks, and which way it moves
        phase: 0, reach: 1.5, duty: 0.6, look: 0.12, tail: 0.4,
        state: "wait", at: now + 250 + Math.random() * 300,
        vmax: 0.42 * Math.min(1, 0.55 + W / 1400),
        colors: coat && { coat: coat[0], light: coat[1], dark: coat[2] },
        mouth: null,
      },
    };
  }

  function puff(x, now, size) { puffs.push({ x, born: now, size }); }

  // ---- what the dog does ----

  function update(now, dt) {
    const { ball: b, dog: d, dir } = scene;
    b.acc += dt;
    while (b.acc >= STEP) {
      b.acc -= STEP;
      if (stepBall(b)) puff(b.x, now, 0.8);
    }

    let want = 0, lookTo = -0.12;
    if (d.state === "wait" && now >= d.at) d.state = "chase";
    if (d.state === "chase") {
      // run at the ball, easing off as the mouth gets close; near it, keep the nose on the ball
      const gap = d.mouth ? (b.x - d.mouth.x) * dir : Infinity;
      want = Math.max(-0.05, Math.min(d.vmax, Math.max(0, b.vx * dir) + gap * 0.006));
      lookTo = 0.12;
      if (gap < 70 * d.s && d.neck) {
        const aim = Math.atan2(b.y - d.neck.y, (b.x - d.neck.x) * dir) + 0.1;
        lookTo = Math.max(-0.6, Math.min(1.2, aim));
      }
      if (d.mouth && Math.hypot(b.x - d.mouth.x, b.y - d.mouth.y) < 6.5 * d.s) {
        d.state = "caught"; d.at = now;
        b.held = true; b.heldAt = now; b.from = { x: b.x, y: b.y };
      }
    } else if (d.state === "caught" && now - d.at > 1100) {
      d.state = "turn"; d.at = now;
    } else if (d.state === "turn") {
      // a quick cartoon about-face
      const k = Math.min(1, (now - d.at) / 200);
      d.face = dir * Math.cos(Math.PI * k);
      if (k === 1) { d.state = "back"; d.heading = -dir; }
    } else if (d.state === "back") {
      want = 0.22 * d.s;
      if (dir > 0 ? d.x < -70 * d.s : d.x > W + 70 * d.s) {
        scene = null;
        nextAt = now + 3000 + Math.random() * 5000;
        return;
      }
    }

    const accel = 0.0011 * dt;
    d.v += Math.max(-accel * 1.6, Math.min(accel, want - d.v));
    d.x += d.heading * d.v * dt;
    d.look += (lookTo - d.look) * Math.min(1, dt / 90);

    // gait: longer strides and less time on the ground as the dog speeds up,
    // with the phase advancing so feet on the ground stay planted
    const r = Math.min(1, Math.abs(d.v) / 0.4);
    d.reach = 1.5 + 9 * r;
    d.duty = 0.62 - 0.27 * r;
    const prev = d.phase;
    d.phase = (((d.phase + (d.v * dt) / ((2 * d.reach * d.s) / d.duty)) % 1) + 1) % 1;
    if (r > 0.5 && d.phase < prev) puff(d.x - d.heading * 16 * d.s, now, 0.6 + r * 0.4);
  }

  // ---- drawing ----

  // Two-bone IK: where the middle joint goes so bones a and b reach from root to target.
  // bend = 1 puts the joint behind the line (elbows), -1 in front (stifles).
  // Returns the joint and where the end of bone b actually lands, in case the target is out of reach.
  function ik(root, target, a, b, bend) {
    const dx = target.x - root.x, dy = target.y - root.y;
    const d = Math.min(Math.max(Math.hypot(dx, dy), Math.abs(a - b) + 0.01), a + b - 0.01);
    const t = Math.atan2(dy, dx) + bend * Math.acos((a * a + d * d - b * b) / (2 * a * d));
    const j = { x: root.x + Math.cos(t) * a, y: root.y + Math.sin(t) * a };
    const u = Math.atan2(target.y - j.y, target.x - j.x);
    return [j, { x: j.x + Math.cos(u) * b, y: j.y + Math.sin(u) * b }];
  }

  function line(x0, y0, x1, y1) {
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }

  // A tapered bone from p (width w1) to q (width w2), with rounded ends.
  function limb(p, q, w1, w2) {
    const a = Math.atan2(q.y - p.y, q.x - p.x), nx = -Math.sin(a) / 2, ny = Math.cos(a) / 2;
    ctx.beginPath();
    ctx.moveTo(p.x + nx * w1, p.y + ny * w1);
    ctx.lineTo(q.x + nx * w2, q.y + ny * w2);
    ctx.lineTo(q.x - nx * w2, q.y - ny * w2);
    ctx.lineTo(p.x - nx * w1, p.y - ny * w1);
    ctx.fill();
    ctx.beginPath(); ctx.arc(p.x, p.y, w1 / 2, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(q.x, q.y, w2 / 2, 0, TAU); ctx.fill();
  }

  function paw(p) {
    ctx.beginPath(); ctx.ellipse(p.x + 1.2, p.y, 2.9, 1.7, 0, 0, TAU); ctx.fill();
  }

  // An angle from straight down, positive leaning forward, as an offset of length len.
  function lean(angle, len) { return { x: Math.sin(angle) * len, y: Math.cos(angle) * len }; }

  // Front leg: shoulder, elbow pointing back, forearm, then a wrist that folds the paw up mid-stride.
  function frontLeg(root, f, w) {
    const fold = f.k >= 0 && f.k < 0.75 ? Math.sin((Math.PI * f.k) / 0.75) : 0;
    const p = lean(0.2 - 1.7 * fold, 4.5);
    const [elbow, wrist] = ik(root, { x: f.x - p.x, y: f.y - p.y }, 9.5, 11, 1);
    limb(root, elbow, 7 * w, 5 * w);
    limb(elbow, wrist, 4.6 * w, 3.6 * w);
    const end = { x: wrist.x + p.x, y: wrist.y + p.y };
    limb(wrist, end, 3.4 * w, 3 * w);
    paw(end);
  }

  // Back leg: hip, stifle pointing forward, hock pointing back, then the paw.
  // The thigh is a solid shape from the flank and the point of the rump down to the stifle.
  function backLeg(root, f, w, rump, flank) {
    const p = lean(f.k >= 0 ? 0.15 + 0.6 * Math.sin(Math.PI * f.k) : 0.15, 7);
    const [stifle, hock] = ik(root, { x: f.x - p.x, y: f.y - p.y }, 11, 11, -1);
    ctx.beginPath();
    ctx.moveTo(flank.x, flank.y);
    ctx.quadraticCurveTo(stifle.x + 4 * w, (flank.y + stifle.y) / 2, stifle.x + 2.5 * w, stifle.y);
    ctx.lineTo(stifle.x - 2.5 * w, stifle.y + 1.5 * w);
    ctx.quadraticCurveTo(rump.x - 1.5, (rump.y + stifle.y) / 2 + 2, rump.x, rump.y);
    ctx.closePath();
    ctx.fill();
    limb(stifle, hock, 5 * w, 3.6 * w);
    const end = { x: hock.x + p.x, y: hock.y + p.y };
    limb(hock, end, 3.6 * w, 3 * w);
    paw(end);
  }

  // Level back, deep chest, tucked waist, rounded rump.
  function bodyPath() {
    ctx.beginPath();
    ctx.moveTo(-20, -8);
    ctx.quadraticCurveTo(-4, -10.5, 12, -10);
    ctx.bezierCurveTo(18, -10, 23, -4, 22, 2);
    ctx.bezierCurveTo(21, 8, 16, 11, 9, 11);
    ctx.bezierCurveTo(3, 11, -2, 5, -7, 4);
    ctx.bezierCurveTo(-12, 3, -18, 3, -21, 1);
    ctx.bezierCurveTo(-23.5, 0, -24, -3, -23, -5);
    ctx.quadraticCurveTo(-22, -7.5, -20, -8);
  }

  function drawDog(d, now, c) {
    const s = d.s;
    const r = Math.min(1, Math.abs(d.v) / 0.4);
    const ph = d.phase;
    const proud = d.state !== "wait" && d.state !== "chase";
    const happy = d.state === "caught" ? now - d.at : Infinity;
    const dip = Math.max(0, Math.min(1, (d.look - 0.3) / 0.85));

    // body: bobs, stretches and rocks with the gallop, and tips forward to grab the ball
    let bob = -r * 3 * (0.5 + 0.5 * Math.cos(TAU * (ph - 0.3))) + dip * 2.5;
    if (happy < 700) bob -= Math.abs(Math.sin((happy / 700) * TAU)) * 4 * (1 - happy / 700); // two little hops
    const stretch = r * 0.08 * Math.sin(TAU * (ph - 0.05));
    const pitch = r * 0.07 * Math.sin(TAU * (ph + 0.2)) + dip * 0.12;
    const headPitch = d.look + r * 0.06 * Math.sin(TAU * (ph + 0.45));

    const base = new DOMMatrix([dpr, 0, 0, dpr, 0, 0]);
    const D = new DOMMatrix().translate(d.x, ground).scale(d.face * s, s);
    const B = D.translate(0, -24 + bob).rotate(pitch * DEG).scale(1 + stretch, 1);
    const Hd = B.translate(14, -5).scale(1 / (1 + stretch), 1).rotate(headPitch * DEG);
    const local = D.inverse().multiply(B);
    const shoulder = local.transformPoint(new DOMPoint(15, 0));
    const hip = local.transformPoint(new DOMPoint(-14, -1));
    const rump = local.transformPoint(new DOMPoint(-23.3, -1.5));
    const flank = local.transformPoint(new DOMPoint(-8, 2));

    // feet: planted while on the ground (k = -1), then lifted and swung forward (k = 0..1)
    const lift = (1.5 + 6 * r) * Math.min(1, Math.abs(d.v) / 0.03);
    function foot(off, baseX) {
      const u = (ph + off) % 1;
      if (u < d.duty) return { x: baseX + d.reach * (1 - (2 * u) / d.duty), y: -1.7, k: -1 };
      const k = (u - d.duty) / (1 - d.duty), e = (1 - Math.cos(Math.PI * k)) / 2;
      return { x: baseX + d.reach * (2 * e - 1), y: -1.7 - lift * Math.sin(Math.PI * k), k };
    }

    // shadow
    ctx.setTransform(base);
    ctx.fillStyle = c.ink;
    ctx.globalAlpha = 0.08;
    ctx.beginPath(); ctx.ellipse(d.x, ground, 22 * s * Math.max(0.3, Math.abs(d.face)), 2.6 * s, 0, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;

    ctx.lineCap = "round";

    // far legs, in the darker shade, a step out of sync with the near ones
    ctx.setTransform(base.multiply(D));
    ctx.fillStyle = c.dark;
    backLeg({ x: hip.x + 3, y: hip.y }, foot(0.18, hip.x - 2), 0.85, { x: rump.x + 3, y: rump.y }, { x: flank.x + 3, y: flank.y });
    frontLeg({ x: shoulder.x + 3, y: shoulder.y }, foot(0.68, shoulder.x + 2), 0.85);

    // tail: streams out behind at a run, wags high when pleased
    const tailTo = proud ? 0.95 : 0.35;
    d.tail += (tailTo - d.tail) * 0.08;
    const wag = proud ? Math.sin(now * (d.state === "back" ? 0.025 : 0.035)) * 0.4 : Math.sin(TAU * ph * 2) * 0.18;
    const ta = d.tail + wag;
    ctx.setTransform(base.multiply(B));
    ctx.strokeStyle = c.coat;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-21, -6);
    ctx.quadraticCurveTo(-21 - Math.cos(ta - 0.5) * 9, -6 - Math.sin(ta - 0.5) * 9, -21 - Math.cos(ta) * 15, -6 - Math.sin(ta) * 15);
    ctx.stroke();

    // body, with a lighter chest
    ctx.fillStyle = c.coat;
    bodyPath(); ctx.fill();
    ctx.save();
    bodyPath(); ctx.clip();
    ctx.fillStyle = c.light;
    ctx.beginPath(); ctx.ellipse(20, 4, 5, 8, 0.2, 0, TAU); ctx.fill();
    ctx.restore();

    // near legs
    ctx.setTransform(base.multiply(D));
    ctx.fillStyle = c.coat;
    backLeg(hip, foot(0, hip.x - 5), 1, rump, flank);
    frontLeg(shoulder, foot(0.5, shoulder.x - 1), 1);

    // head
    ctx.setTransform(base.multiply(Hd));
    ctx.strokeStyle = ctx.fillStyle = c.coat;
    ctx.lineWidth = 11;
    line(-1, 3, 6, -6);
    ctx.strokeStyle = c.collar;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "butt";
    line(-2.1, -5.1, 7.1, 2.1);
    ctx.lineCap = "round";
    ctx.fillStyle = "#e2ad2f";
    ctx.beginPath(); ctx.arc(6.9, 3.8, 1.3, 0, TAU); ctx.fill();

    // tongue out while running, tucked away when carrying the ball
    if (r > 0.25 && !proud) {
      ctx.fillStyle = "#e58a96";
      ctx.beginPath(); ctx.ellipse(19, -1.6 + Math.sin(TAU * ph) * 0.6, 1.8, 2.9, 0.35, 0, TAU); ctx.fill();
    }
    ctx.fillStyle = c.coat;
    ctx.beginPath(); ctx.ellipse(10, -9, 7.5, 6.5, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(18, -5.8, 6.5, 3.9, 0.1, 0, TAU); ctx.fill();
    ctx.fillStyle = c.light;
    ctx.beginPath(); ctx.ellipse(18.5, -3.5, 4.8, 1.6, 0.1, 0, TAU); ctx.fill();
    ctx.fillStyle = "#222";
    ctx.beginPath(); ctx.arc(24.2, -7.2, 1.9, 0, TAU); ctx.fill();
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath(); ctx.arc(13.5, -11, 1.3, 0, TAU); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(13.9, -11.5, 0.4, 0, TAU); ctx.fill();

    // floppy ear: blown back at a run, hanging down when the head drops
    const ear = 0.2 + r * 0.9 + r * 0.3 * Math.sin(TAU * (ph - 0.2)) - headPitch * 0.6
      + (happy < 1500 ? Math.sin(now * 0.02) * 0.12 : 0);
    ctx.save();
    ctx.translate(7, -13);
    ctx.rotate(ear);
    ctx.fillStyle = c.dark;
    ctx.beginPath();
    ctx.moveTo(-1, 0);
    ctx.bezierCurveTo(4, 1, 4.5, 9, 0.5, 11);
    ctx.bezierCurveTo(-3.5, 9.5, -3.5, 3, -1, 0);
    ctx.fill();
    ctx.restore();

    ctx.setTransform(base);
    const m = Hd.transformPoint(new DOMPoint(20.5, -2));
    const n = Hd.transformPoint(new DOMPoint(0, 0));
    d.mouth = { x: m.x, y: m.y };
    d.neck = { x: n.x, y: n.y };
  }

  function drawBall(b, now) {
    if (b.held) {
      // lift it into the dog's mouth
      const k = Math.min(1, (now - b.heldAt) / 150);
      b.x = b.from.x + (scene.dog.mouth.x - b.from.x) * k;
      b.y = b.from.y + (scene.dog.mouth.y - b.from.y) * k;
    }
    const c = colors();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // shadow, smaller and fainter the higher the ball is
    const k = Math.max(0.25, 1 - (ground - b.y - b.r) / 110);
    ctx.fillStyle = c.ink;
    ctx.globalAlpha = 0.12 * k;
    ctx.beginPath(); ctx.ellipse(b.x, ground, b.r * 1.3 * k, b.r * 0.35 * k, 0, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;

    ctx.save();
    const sq = b.held ? 0 : b.squash;
    ctx.translate(b.x, b.y + b.r * 0.25 * sq);
    ctx.scale(1 + 0.25 * sq, 1 - 0.25 * sq);
    const g = ctx.createRadialGradient(-b.r * 0.35, -b.r * 0.4, b.r * 0.1, 0, 0, b.r);
    g.addColorStop(0, "#eef58a");
    g.addColorStop(1, "#bccd2e");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, b.r, 0, TAU); ctx.fill();
    ctx.clip();
    ctx.rotate(b.spin);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = Math.max(0.8, b.r * 0.18);
    ctx.beginPath(); ctx.arc(-b.r * 1.3, 0, b.r * 0.95, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(b.r * 1.3, 0, b.r * 0.95, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    const dt = Math.min(50, now - last || 16);
    last = now;
    const c = colors();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (!still) {
      if (!scene && now > nextAt) startThrow(now);
      if (scene) update(now, dt);
    }

    if (scene) {
      const d = scene.dog;
      drawDog(d, now, d.colors ? { ...c, ...d.colors } : c);
      drawBall(scene.ball, now);
    }

    // dust from bounces and paws
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    puffs = puffs.filter((p) => now - p.born < 500);
    ctx.strokeStyle = c.soft;
    ctx.lineWidth = 1;
    for (const p of puffs) {
      const age = (now - p.born) / 500;
      ctx.globalAlpha = (1 - age) * 0.9;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(p.x + side * (2 + age * 7) * p.size, ground - 1.5 - age * 3, (1 + age * 3) * p.size, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // the ground, plus two faint lines below it
    ctx.strokeStyle = c.ink;
    ctx.lineWidth = 1.2;
    line(0, ground, W, ground);
    ctx.strokeStyle = c.soft;
    ctx.lineWidth = 1;
    line(W * 0.12, ground + 12, W * 0.38, ground + 12);
    line(W * 0.58, ground + 22, W * 0.88, ground + 22);

    if (!still) requestAnimationFrame(frame);
  }

  // With reduced motion: a dog standing over its ball.
  function stillScene() {
    const s = 1.1;
    scene = {
      dir: 1,
      dog: { x: W * 0.42, v: 0, s, face: 1, heading: 1, phase: 0, reach: 1.5, duty: 0.6, look: -0.12, tail: 0.95, state: "still", at: 0 },
      ball: { x: W * 0.42 + 40 * s, y: ground - 4.2 * s, r: 4.2 * s, spin: 0.6, squash: 0, held: false },
    };
  }

  canvas.addEventListener("click", (e) => {
    if (still || scene) return;
    const r = canvas.getBoundingClientRect();
    startThrow(performance.now(), e.clientX - r.left);
  });
  window.addEventListener("resize", () => { resize(); if (still) { stillScene(); frame(0); } });

  resize();
  if (still) stillScene();
  requestAnimationFrame(frame);
})();
