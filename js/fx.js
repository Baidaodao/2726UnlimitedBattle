/* ============================================================
 * 纪堂 2726 — 战斗特效引擎
 * 基于 1600×900 固定坐标系 Canvas + DOM 飘字 + 屏幕震动/闪白
 * 所有技能特效均由原生 Canvas 2D 绘制，无外部资源。
 * ============================================================ */
(function () {
  'use strict';

  const W = 1600;
  const H = 900;
  let canvas = null;
  let ctx = null;
  let stage = null;
  let floatLayer = null;
  let flashEl = null;
  let entities = [];
  let running = false;
  let lastTs = 0;
  let rafId = null;

  const TAU = Math.PI * 2;
  const rand = (a, b) => (a == null ? Math.random() : a + Math.random() * ((b == null ? 1 : b) - a));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOut = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const lerp = (a, b, t) => a + (b - a) * t;
  const lerpPt = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });

  function init(stageEl, canvasEl, floatEl, flashLayerEl) {
    stage = stageEl;
    canvas = canvasEl;
    floatLayer = floatEl;
    flashEl = flashLayerEl;
    ctx = canvas.getContext('2d');
    entities = [];
    running = false;
    lastTs = 0;
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    if (floatLayer) floatLayer.innerHTML = '';
  }

  function add(e) {
    entities.push(e);
    ensureLoop();
  }

  function ensureLoop() {
    if (running || !ctx) return;
    running = true;
    lastTs = performance.now();
    rafId = requestAnimationFrame(loop);
  }

  function loop(ts) {
    if (!ctx) { running = false; return; }
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);

    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e.dead) e.update(dt);
    }
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (e.dead) continue;
      ctx.save();
      e.draw(ctx);
      ctx.restore();
    }
    // 清理已结束的实体
    let hasAlive = false;
    for (let i = 0; i < entities.length; i++) { if (!entities[i].dead) { hasAlive = true; break; } }
    if (hasAlive) {
      entities = entities.filter(e => !e.dead);
      rafId = requestAnimationFrame(loop);
    } else {
      entities = [];
      ctx.clearRect(0, 0, W, H);
      running = false;
      rafId = null;
    }
  }

  function clear() {
    entities = [];
    running = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, W, H);
    }
    if (floatLayer) floatLayer.innerHTML = '';
    if (flashEl) {
      try { flashEl.getAnimations().forEach(a => a.cancel()); } catch (e) { /* noop */ }
      flashEl.style.opacity = '0';
    }
    if (stage) {
      try { stage.getAnimations().forEach(a => a.cancel()); } catch (e) { /* noop */ }
    }
  }

  /** 计算元素中心在舞台坐标系中的位置 */
  function domPoint(el) {
    if (!el || !stage) return { x: W / 2, y: H / 2 };
    const r = el.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const scale = s.width / W || 1;
    return { x: (r.left + r.width / 2 - s.left) / scale, y: (r.top + r.height / 2 - s.top) / scale };
  }

  /* ============================================================
   * 基础图元
   * ============================================================ */
  function makeParticle(o) {
    const life = o.life == null ? rand(0.45, 0.95) : o.life;
    return {
      kind: 'p', x: o.x, y: o.y, vx: o.vx || 0, vy: o.vy || 0, g: o.g || 0,
      drag: o.drag == null ? 0.982 : o.drag, life, maxLife: life,
      size: o.size == null ? rand(2.5, 6) : o.size,
      color: o.color || '#ffffff', shape: o.shape || 'circle',
      rot: o.rot == null ? rand(0, TAU) : o.rot, vr: o.vr == null ? rand(-6, 6) : o.vr,
      additive: o.additive !== false, fade: o.fade || 1, shrink: o.shrink !== false,
      dead: false,
      update(dt) {
        const damp = Math.pow(this.drag, dt * 60);
        this.vx *= damp; this.vy *= damp;
        this.vy += this.g * dt;
        this.x += this.vx * dt; this.y += this.vy * dt;
        this.rot += this.vr * dt;
        this.life -= dt;
        if (this.life <= 0) this.dead = true;
      },
      draw(c) {
        const t = clamp(this.life / this.maxLife, 0, 1);
        c.globalAlpha = Math.pow(t, this.fade);
        c.globalCompositeOperation = this.additive ? 'lighter' : 'source-over';
        c.fillStyle = this.color; c.strokeStyle = this.color;
        const s = this.size * (this.shrink ? (0.35 + 0.65 * t) : 1);
        if (this.shape === 'spark') {
          c.lineWidth = Math.max(1, s * 0.45);
          c.lineCap = 'round';
          const tx = this.x - this.vx * 0.035;
          const ty = this.y - this.vy * 0.035;
          c.beginPath(); c.moveTo(this.x, this.y); c.lineTo(tx, ty); c.stroke();
        } else if (this.shape === 'diamond') {
          c.translate(this.x, this.y); c.rotate(this.rot);
          c.beginPath(); c.moveTo(0, -s * 1.25); c.lineTo(s * 0.78, 0); c.lineTo(0, s * 1.25); c.lineTo(-s * 0.78, 0); c.closePath(); c.fill();
        } else if (this.shape === 'petal') {
          c.translate(this.x, this.y); c.rotate(this.rot);
          c.beginPath(); c.ellipse(0, 0, s * 1.25, s * 0.58, 0, 0, TAU); c.fill();
        } else if (this.shape === 'plus') {
          c.translate(this.x, this.y); c.rotate(this.rot);
          c.fillRect(-s * 1.2, -s * 0.22, s * 2.4, s * 0.44);
          c.fillRect(-s * 0.22, -s * 1.2, s * 0.44, s * 2.4);
        } else if (this.shape === 'heart') {
          c.translate(this.x, this.y); c.rotate(this.rot);
          const hs = s * 0.9;
          c.beginPath();
          c.moveTo(0, hs);
          c.bezierCurveTo(-hs * 1.9, -hs * 0.15, -hs * 0.95, -hs * 1.45, 0, -hs * 0.55);
          c.bezierCurveTo(hs * 0.95, -hs * 1.45, hs * 1.9, -hs * 0.15, 0, hs);
          c.closePath(); c.fill();
        } else if (this.shape === 'ring') {
          c.lineWidth = Math.max(1.5, s * 0.32);
          c.beginPath(); c.arc(this.x, this.y, s * 1.2, 0, TAU); c.stroke();
        } else {
          c.beginPath(); c.arc(this.x, this.y, s, 0, TAU); c.fill();
        }
      }
    };
  }

  function burst(x, y, opts) {
    opts = opts || {};
    const count = opts.count == null ? 20 : opts.count;
    const colors = opts.colors || [opts.color || '#ffffff'];
    const speed = opts.speed == null ? 280 : opts.speed;
    const spread = opts.spread == null ? TAU : opts.spread;
    const angle = opts.angle == null ? 0 : opts.angle;
    const shapes = opts.shapes || ['spark', 'circle'];
    for (let i = 0; i < count; i++) {
      const a = spread >= TAU - 0.01 ? rand(0, TAU) : angle + rand(-0.5, 0.5) * spread;
      const sp = speed * rand(0.3, 1.05);
      add(makeParticle({
        x: x + rand(-(opts.jitter || 0), (opts.jitter || 0)),
        y: y + rand(-(opts.jitter || 0), (opts.jitter || 0)),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        g: opts.g == null ? 0 : opts.g,
        drag: opts.drag,
        life: rand((opts.life || 0.7) * 0.55, (opts.life || 0.7) * 1.25),
        size: rand((opts.size || 5) * 0.5, (opts.size || 5) * 1.35),
        color: colors[(Math.random() * colors.length) | 0],
        shape: shapes[(Math.random() * shapes.length) | 0],
        vr: rand(-10, 10)
      }));
    }
  }

  function ring(x, y, opts) {
    opts = opts || {};
    const life = opts.life || 0.5;
    add({
      kind: 'ring', x, y, life, maxLife: life,
      r0: opts.r0 == null ? 12 : opts.r0, r1: opts.r1 == null ? 140 : opts.r1,
      width: opts.width || 6, color: opts.color || '#ffffff',
      fill: opts.fill || null, alpha: opts.alpha == null ? 1 : opts.alpha,
      additive: opts.additive !== false, dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const r = lerp(this.r0, this.r1, easeOut(t));
        const a = this.alpha * Math.pow(1 - t, 1.25);
        c.globalAlpha = a;
        c.globalCompositeOperation = this.additive ? 'lighter' : 'source-over';
        if (this.fill) {
          c.fillStyle = this.fill; c.globalAlpha = a * 0.25;
          c.beginPath(); c.arc(this.x, this.y, r, 0, TAU); c.fill();
          c.globalAlpha = a;
        }
        c.strokeStyle = this.color; c.lineWidth = Math.max(0.5, this.width * (1 - t * 0.65));
        c.beginPath(); c.arc(this.x, this.y, r, 0, TAU); c.stroke();
      }
    });
  }

  function orb(x, y, opts) {
    opts = opts || {};
    const life = opts.life || 0.5;
    add({
      kind: 'orb', x, y, life, maxLife: life,
      r0: opts.r0 == null ? 10 : opts.r0, r1: opts.r1 == null ? 140 : opts.r1,
      color: opts.color || '#ffffff', core: opts.core || '#ffffff',
      alpha: opts.alpha == null ? 1 : opts.alpha, dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const r = lerp(this.r0, this.r1, easeOut(t));
        const a = this.alpha * Math.pow(1 - t, 1.4);
        c.globalCompositeOperation = 'lighter';
        const g = c.createRadialGradient(this.x, this.y, 0, this.x, this.y, r);
        g.addColorStop(0, this.core); g.addColorStop(0.28, this.color); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = a * 0.95; c.fillStyle = g;
        c.beginPath(); c.arc(this.x, this.y, r, 0, TAU); c.fill();
        c.globalAlpha = a; c.fillStyle = this.core;
        c.beginPath(); c.arc(this.x, this.y, r * 0.16, 0, TAU); c.fill();
      }
    });
  }

  function slash(x1, y1, x2, y2, opts) {
    opts = opts || {};
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const curve = opts.curve == null ? 26 : opts.curve;
    const cx = (x1 + x2) / 2 + nx * curve;
    const cy = (y1 + y2) / 2 + ny * curve;
    const life = opts.life || 0.34;
    add({
      kind: 'slash', life, maxLife: life, x1, y1, x2, y2, cx, cy,
      width: opts.width || 24, color: opts.color || '#c8ffe0',
      core: opts.core || '#ffffff', dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const reveal = clamp(t / 0.26, 0, 1);
        const fade = 1 - Math.pow(t, 2.2);
        c.globalCompositeOperation = 'lighter';
        c.lineCap = 'round';
        // 由起点向终点快速划出
        const ex = lerp(x1, x2, reveal), ey = lerp(y1, y2, reveal);
        // 控制点随进度移动，保持曲线形状
        const rcx = lerp(x1, x2, 0.5 * reveal) + nx * curve * reveal;
        const rcy = lerp(y1, y2, 0.5 * reveal) + ny * curve * reveal;
        const passes = [
          { w: this.width * 2.0, a: 0.18 * fade, col: this.color },
          { w: this.width, a: 0.8 * fade, col: this.color },
          { w: Math.max(2, this.width * 0.26), a: 0.98 * fade, col: this.core }
        ];
        passes.forEach(p => {
          c.globalAlpha = p.a; c.strokeStyle = p.col; c.lineWidth = Math.max(0.8, p.w);
          c.beginPath(); c.moveTo(x1, y1); c.quadraticCurveTo(rcx, rcy, ex, ey); c.stroke();
        });
      }
    });
  }

  function beam(x1, y1, x2, y2, opts) {
    opts = opts || {};
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const life = opts.life || 0.36;
    const segs = opts.segs || 11;
    add({
      kind: 'beam', x1, y1, x2, y2, nx, ny, len, segs, life, maxLife: life,
      width: opts.width || 26, color: opts.color || '#7fe8ff', core: opts.core || '#ffffff',
      jitter: opts.jitter == null ? 22 : opts.jitter, dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const fade = t < 0.1 ? t / 0.1 : (1 - Math.pow((t - 0.1) / 0.9, 1.7));
        const pts = [{ x: x1, y: y1 }];
        for (let i = 1; i < segs; i++) {
          const env = Math.pow(Math.sin(Math.PI * i / segs), 0.7);
          const off = (Math.random() * 2 - 1) * this.jitter * env;
          pts.push({ x: x1 + dx * (i / segs) + nx * off, y: y1 + dy * (i / segs) + ny * off });
        }
        pts.push({ x: x2, y: y2 });
        c.globalCompositeOperation = 'lighter';
        c.lineCap = 'round'; c.lineJoin = 'round';
        const passes = [
          { w: this.width * 2.4, a: 0.16 * fade, col: this.color },
          { w: this.width, a: 0.62 * fade, col: this.color },
          { w: Math.max(2, this.width * 0.3), a: 0.98 * fade, col: this.core }
        ];
        passes.forEach(p => {
          c.globalAlpha = p.a; c.strokeStyle = p.col; c.lineWidth = Math.max(0.8, p.w);
          c.beginPath(); c.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
          c.stroke();
        });
        // 端点光球
        const rg = c.createRadialGradient(x2, y2, 0, x2, y2, this.width * 2.2);
        rg.addColorStop(0, this.core); rg.addColorStop(0.3, this.color); rg.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = 0.85 * fade; c.fillStyle = rg;
        c.beginPath(); c.arc(x2, y2, this.width * 2.2, 0, TAU); c.fill();
      }
    });
  }

  function pillar(x, yTop, yBottom, opts) {
    opts = opts || {};
    const life = opts.life || 0.55;
    add({
      kind: 'pillar', x, yTop, yBottom, life, maxLife: life,
      width: opts.width || 70, color: opts.color || '#ffd36e', core: opts.core || '#ffffff', dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const fade = t < 0.14 ? t / 0.14 : Math.pow(1 - (t - 0.14) / 0.86, 1.25);
        const w = this.width * (0.72 + 0.38 * Math.sin(Math.min(1, t * 1.5) * Math.PI * 0.5));
        c.globalCompositeOperation = 'lighter';
        // 地面光晕
        const gy = c.createRadialGradient(x, yBottom, 0, x, yBottom, w * 1.7);
        gy.addColorStop(0, this.core); gy.addColorStop(0.3, this.color); gy.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = 0.8 * fade; c.fillStyle = gy;
        c.save(); c.translate(x, yBottom); c.scale(1, 0.36);
        c.beginPath(); c.arc(0, 0, w * 1.7, 0, TAU); c.fill(); c.restore();
        // 光柱
        const g = c.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
        g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.3, this.color); g.addColorStop(0.5, this.core);
        g.addColorStop(0.7, this.color); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = 0.9 * fade; c.fillStyle = g;
        c.fillRect(x - w / 2, yTop, w, yBottom - yTop);
        const g2 = c.createLinearGradient(0, yTop, 0, yBottom);
        g2.addColorStop(0, 'rgba(255,255,255,0)'); g2.addColorStop(0.25, this.core); g2.addColorStop(1, 'rgba(255,255,255,.25)');
        c.globalAlpha = 0.55 * fade; c.fillStyle = g2;
        c.fillRect(x - w * 0.12, yTop, w * 0.24, yBottom - yTop);
      }
    });
  }

  function eclipse(x, y, opts) {
    opts = opts || {};
    const life = opts.life || 1.1;
    add({
      kind: 'eclipse', x, y, life, maxLife: life,
      radius: opts.radius || 150, color: opts.color || '#ff5a3d', core: opts.core || '#ffd166', dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const grow = easeOut(Math.min(1, t / 0.24));
        const fade = t > 0.72 ? 1 - (t - 0.72) / 0.28 : Math.min(1, t / 0.1);
        const R = this.radius * grow;
        c.globalCompositeOperation = 'lighter';
        // 旋转的赤色光芒
        c.save(); c.translate(x, y); c.rotate(t * 1.5);
        for (let i = 0; i < 28; i++) {
          const a = (i / 28) * TAU;
          const long = i % 2 === 0;
          const r1 = R * (long ? 2.7 : 1.9) * (0.82 + 0.18 * Math.sin(t * 9 + i));
          const r0 = R * 1.04;
          c.globalAlpha = (long ? 0.34 : 0.2) * fade;
          c.strokeStyle = i % 3 === 0 ? this.core : this.color;
          c.lineWidth = long ? 5 : 2.5; c.lineCap = 'round';
          c.beginPath();
          c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          c.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          c.stroke();
        }
        c.restore();
        // 外层能量环
        c.globalAlpha = 0.55 * fade; c.strokeStyle = this.core; c.lineWidth = 4;
        c.beginPath(); c.arc(x, y, R * 1.36, 0, TAU); c.stroke();
        c.globalAlpha = 0.32 * fade; c.lineWidth = 14;
        c.beginPath(); c.arc(x, y, R * 1.36, 0, TAU); c.stroke();
        // 黑日
        c.globalCompositeOperation = 'source-over';
        const halo = c.createRadialGradient(x, y, R * 0.8, x, y, R * 1.6);
        halo.addColorStop(0, 'rgba(255,90,61,.55)'); halo.addColorStop(1, 'rgba(255,90,61,0)');
        c.globalAlpha = fade; c.fillStyle = halo;
        c.beginPath(); c.arc(x, y, R * 1.6, 0, TAU); c.fill();
        c.globalAlpha = 0.97 * fade;
        const disc = c.createRadialGradient(x - R * 0.25, y - R * 0.25, R * 0.1, x, y, R);
        disc.addColorStop(0, '#1a0910'); disc.addColorStop(0.72, '#07040a'); disc.addColorStop(1, '#12030a');
        c.fillStyle = disc;
        c.beginPath(); c.arc(x, y, R, 0, TAU); c.fill();
        c.globalAlpha = fade; c.strokeStyle = this.color; c.lineWidth = 7;
        c.beginPath(); c.arc(x, y, R, 0, TAU); c.stroke();
        c.globalCompositeOperation = 'lighter';
        c.globalAlpha = 0.8 * fade; c.strokeStyle = this.core; c.lineWidth = 3;
        c.beginPath(); c.arc(x, y, R * 0.9, -2.25 + t * 2, -1.25 + t * 2); c.stroke();
      }
    });
  }

  function swirl(x, y, opts) {
    opts = opts || {};
    const life = opts.life || 0.9;
    add({
      kind: 'swirl', x, y, life, maxLife: life,
      rx: opts.rx || 130, ry: opts.ry || 44, count: opts.count || 30,
      color: opts.color || '#bfefff', color2: opts.color2 || '#ffffff',
      lift: opts.lift == null ? 110 : opts.lift, dir: opts.dir || 1, dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const fade = Math.min(1, t / 0.12) * Math.pow(1 - t, 0.8);
        c.globalCompositeOperation = 'lighter';
        for (let i = 0; i < this.count; i++) {
          const base = (i / this.count) * TAU;
          const phase = base + this.dir * t * TAU * 2.1;
          const k = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(base * 2 + t * 5));
          const px = x + Math.cos(phase) * this.rx * k;
          const py = y - t * this.lift + Math.sin(phase) * this.ry * k;
          const alpha = fade * (0.35 + 0.65 * k);
          c.globalAlpha = alpha;
          c.fillStyle = i % 3 === 0 ? this.color2 : this.color;
          c.beginPath();
          c.ellipse(px, py, 5 + 9 * k, 2.2 + 2 * k, phase, 0, TAU);
          c.fill();
        }
      }
    });
  }

  function petals(xMin, xMax, yMin, yMax, opts) {
    opts = opts || {};
    const count = opts.count || 24;
    const colors = opts.colors || ['#ffb3d1', '#ff7fb2', '#8ef0e2', '#fff3b0'];
    for (let i = 0; i < count; i++) {
      add(makeParticle({
        x: rand(xMin, xMax), y: rand(yMin, yMax),
        vx: rand(-35, 45), vy: rand(35, 110),
        g: -12, drag: 0.996,
        life: rand(1.1, 2.2), size: rand(7, 14),
        color: colors[(Math.random() * colors.length) | 0],
        shape: 'petal', vr: rand(-3.5, 3.5), additive: false, fade: 0.85
      }));
    }
  }

  function sparkleField(xMin, xMax, yMin, yMax, count, colors, life) {
    const cols = colors || ['#9fe8ff', '#ffd36e', '#ffffff'];
    for (let i = 0; i < (count || 25); i++) {
      add(makeParticle({
        x: rand(xMin, xMax), y: rand(yMin, yMax),
        vx: rand(-18, 18), vy: rand(-70, -20), g: -8, drag: 0.994,
        life: rand((life || 1.0) * 0.5, (life || 1.0) * 1.2),
        size: rand(2.2, 6), color: cols[(Math.random() * cols.length) | 0],
        shape: Math.random() < 0.4 ? 'plus' : 'diamond', vr: rand(-3, 3), fade: 1.2
      }));
    }
  }

  /** 抛射体：返回在命中时刻 resolve 的 Promise */
  function projectile(from, to, opts) {
    opts = opts || {};
    const duration = opts.duration || 200;
    const color = opts.color || '#9fe8ff';
    const core = opts.core || '#ffffff';
    const shape = opts.shape || 'orb';
    const arc = opts.arc || 0;
    const ctrl = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - arc };
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const size = opts.size || 12;
    const start = performance.now();
    add({
      kind: 'proj', from, to, ctrl, angle, color, core, shape, size, duration, start,
      dead: false, last: 0,
      update(dt) {
        const el = performance.now() - this.start;
        const t = clamp(el / this.duration, 0, 1);
        if (Math.random() < 0.8) {
          const p = quad(this.from, this.ctrl, this.to, t);
          add(makeParticle({
            x: p.x + rand(-5, 5), y: p.y + rand(-5, 5),
            vx: rand(-30, 30), vy: rand(-30, 30), life: rand(0.22, 0.45),
            size: rand(2, 5.5), color: Math.random() < 0.3 ? this.core : this.color,
            shape: Math.random() < 0.45 ? 'spark' : 'circle', drag: 0.96
          }));
        }
        if (t >= 1) this.dead = true;
      },
      draw(c) {
        const el = performance.now() - this.start;
        const t = clamp(el / this.duration, 0, 1);
        const p = quad(this.from, this.ctrl, this.to, t);
        const prev = quad(this.from, this.ctrl, this.to, Math.max(0, t - 0.1));
        c.globalCompositeOperation = 'lighter';
        // 拖尾
        const grad = c.createLinearGradient(prev.x, prev.y, p.x, p.y);
        grad.addColorStop(0, 'rgba(255,255,255,0)'); grad.addColorStop(1, this.color);
        c.globalAlpha = 0.8; c.strokeStyle = grad; c.lineWidth = this.size * 1.1; c.lineCap = 'round';
        c.beginPath(); c.moveTo(prev.x, prev.y); c.lineTo(p.x, p.y); c.stroke();
        const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, this.size * 2.6);
        g.addColorStop(0, this.core); g.addColorStop(0.3, this.color); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = 0.95; c.fillStyle = g;
        c.beginPath(); c.arc(p.x, p.y, this.size * 2.6, 0, TAU); c.fill();
        if (this.shape === 'blade') {
          c.save(); c.translate(p.x, p.y); c.rotate(this.angle);
          c.globalAlpha = 0.8; c.fillStyle = this.color;
          c.beginPath(); c.moveTo(-this.size * 3.2, -this.size * 0.28); c.lineTo(this.size * 2.6, 0); c.lineTo(-this.size * 3.2, this.size * 0.28); c.closePath(); c.fill();
          c.fillStyle = this.core; c.beginPath(); c.moveTo(-this.size * 2, -this.size * 0.1); c.lineTo(this.size * 2, 0); c.lineTo(-this.size * 2, this.size * 0.1); c.closePath(); c.fill();
          c.restore();
        }
      }
    });
    return wait(duration);
  }

  function quad(a, b, c, t) {
    const u = 1 - t;
    return { x: u * u * a.x + 2 * u * t * b.x + t * t * c.x, y: u * u * a.y + 2 * u * t * b.y + t * t * c.y };
  }

  /** 源石/能量飞行动画（贝塞尔曲线），返回飞行结束的 Promise */
  function crystal(from, to, opts) {
    opts = opts || {};
    const duration = opts.duration || 520;
    const arc = opts.arc == null ? 150 : opts.arc;
    const ctrl = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - arc };
    const color = opts.color || '#8fe8ff';
    const core = opts.core || '#ffffff';
    const size = opts.size || 20;
    const start = performance.now();
    add({
      kind: 'crystal', from, to, ctrl, color, core, size, duration, start, dead: false,
      update(dt) {
        const t = clamp((performance.now() - this.start) / this.duration, 0, 1);
        if (Math.random() < 0.9) {
          const p = quad(this.from, this.ctrl, this.to, t);
          add(makeParticle({
            x: p.x + rand(-6, 6), y: p.y + rand(-6, 6),
            vx: rand(-25, 25), vy: rand(-25, 25), life: rand(0.25, 0.55),
            size: rand(2.5, 6), color: Math.random() < 0.4 ? this.core : this.color,
            shape: Math.random() < 0.5 ? 'diamond' : 'plus', vr: rand(-5, 5), drag: 0.95
          }));
        }
        if (t >= 1) {
          burst(this.to.x, this.to.y, { count: 18, colors: [this.color, this.core], speed: 180, life: 0.55, size: 5, shapes: ['diamond', 'spark'] });
          ring(this.to.x, this.to.y, { r0: 6, r1: 58, color: this.color, width: 4, life: 0.4 });
          this.dead = true;
        }
      },
      draw(c) {
        const t = clamp((performance.now() - this.start) / this.duration, 0, 1);
        const p = quad(this.from, this.ctrl, this.to, t);
        c.globalCompositeOperation = 'lighter';
        const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, this.size * 2.4);
        g.addColorStop(0, this.core); g.addColorStop(0.28, this.color); g.addColorStop(1, 'rgba(0,0,0,0)');
        c.globalAlpha = 0.9; c.fillStyle = g;
        c.beginPath(); c.arc(p.x, p.y, this.size * 2.4, 0, TAU); c.fill();
        c.save(); c.translate(p.x, p.y); c.rotate(t * 7.5);
        c.fillStyle = this.core; c.globalAlpha = 1;
        const s = this.size * 0.72;
        c.beginPath(); c.moveTo(0, -s * 1.3); c.lineTo(s, 0); c.lineTo(0, s * 1.3); c.lineTo(-s, 0); c.closePath(); c.fill();
        c.strokeStyle = this.color; c.lineWidth = 3; c.stroke();
        c.restore();
      }
    });
    return wait(duration);
  }

  /** 小型塔罗/魔法阵图形 */
  function magicCircle(x, y, opts) {
    opts = opts || {};
    const life = opts.life || 0.9;
    add({
      kind: 'magic', x, y, life, maxLife: life, radius: opts.radius || 120,
      color: opts.color || '#ffd36e', spin: opts.spin || 0.8, dead: false,
      update(dt) { this.life -= dt; if (this.life <= 0) this.dead = true; },
      draw(c) {
        const t = clamp(1 - this.life / this.maxLife, 0, 1);
        const fade = Math.min(1, t / 0.15) * Math.pow(1 - Math.max(0, (t - 0.65) / 0.35), 1.2);
        const R = this.radius * easeOut(Math.min(1, t / 0.3));
        c.save(); c.translate(x, y); c.scale(1, opts.flat == null ? 0.46 : opts.flat);
        c.globalCompositeOperation = 'lighter';
        c.globalAlpha = 0.85 * fade; c.strokeStyle = this.color; c.lineWidth = 4;
        c.rotate(t * this.spin * Math.PI);
        c.beginPath(); c.arc(0, 0, R, 0, TAU); c.stroke();
        c.lineWidth = 2.5; c.beginPath(); c.arc(0, 0, R * 0.78, 0, TAU); c.stroke();
        c.beginPath(); c.arc(0, 0, R * 0.36, 0, TAU); c.stroke();
        // 六芒星
        c.lineWidth = 3;
        for (let k = 0; k < 2; k++) {
          c.beginPath();
          for (let i = 0; i < 3; i++) {
            const a = (i / 3) * TAU + k * Math.PI / 3;
            const px = Math.cos(a) * R * 0.78, py = Math.sin(a) * R * 0.78;
            if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
          }
          c.closePath(); c.stroke();
        }
        // 刻度
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * TAU;
          c.beginPath();
          c.moveTo(Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82);
          c.lineTo(Math.cos(a) * R * 0.95, Math.sin(a) * R * 0.95);
          c.stroke();
        }
        c.restore();
      }
    });
  }

  /* ============================================================
   * DOM 层特效：飘字 / 闪屏 / 震屏
   * ============================================================ */
  function floatText(x, y, text, cls, opts) {
    if (!floatLayer) return;
    opts = opts || {};
    const el = document.createElement('div');
    el.className = 'float-text ' + (cls || '');
    el.textContent = text;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    if (opts.fontSize) el.style.fontSize = opts.fontSize + 'px';
    floatLayer.appendChild(el);
    const dx = (opts.dx == null ? rand(-12, 12) : opts.dx);
    const rise = opts.rise == null ? 84 : opts.rise;
    const delay = opts.delay || 0;
    const dur = opts.duration || 1000;
    const anim = el.animate([
      { transform: 'translate(-50%,-50%) scale(.45)', opacity: 0 },
      { transform: `translate(calc(-50% + ${dx * 0.25}px), calc(-50% - ${rise * 0.3}px)) scale(1.22)`, opacity: 1, offset: 0.16 },
      { transform: `translate(calc(-50% + ${dx * 0.65}px), calc(-50% - ${rise * 0.66}px)) scale(1)`, opacity: 1, offset: 0.58 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% - ${rise}px)) scale(.86)`, opacity: 0 }
    ], { duration: dur, delay, easing: 'cubic-bezier(.16,.8,.3,1)', fill: 'both' });
    anim.onfinish = () => el.remove();
    anim.oncancel = () => el.remove();
  }

  function flash(color, duration, peak) {
    if (!flashEl) return;
    try { flashEl.getAnimations().forEach(a => a.cancel()); } catch (e) { /* noop */ }
    flashEl.style.backgroundColor = color || '#ffffff';
    flashEl.animate([
      { opacity: 0 }, { opacity: peak == null ? 0.6 : peak, offset: 0.14 }, { opacity: 0 }
    ], { duration: duration || 420, easing: 'ease-out' });
  }

  function shake(power, duration) {
    if (!stage) return;
    power = power == null ? 10 : power;
    duration = duration || 320;
    try { stage.getAnimations().forEach(a => a.cancel()); } catch (e) { /* noop */ }
    const frames = [];
    const steps = 9;
    for (let i = 0; i <= steps; i++) {
      const k = 1 - i / steps;
      frames.push({ transform: `translate(${(Math.random() * 2 - 1) * power * k}px, ${(Math.random() * 2 - 1) * power * 0.72 * k}px)` });
    }
    frames.push({ transform: 'translate(0px, 0px)' });
    try { stage.animate(frames, { duration, easing: 'ease-out' }); } catch (e) { /* noop */ }
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  window.JT = window.JT || {};
  window.JT.FX = {
    W, H, init, clear, domPoint,
    burst, ring, orb, slash, beam, pillar, eclipse, swirl, petals, sparkleField,
    projectile, crystal, magicCircle, floatText, flash, shake, wait
  };
})();
