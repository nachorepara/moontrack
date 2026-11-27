/* MoonTrack — cámara + brújula + camino de la luna. */
(function () {
  "use strict";
  const rad = Math.PI / 180;
  const $ = (id) => document.getElementById(id);
  const video = $("video");
  const sky = $("sky");
  const ctx = sky.getContext("2d");

  const BUENOS_AIRES = { lat: -34.6037, lng: -58.3816 };
  const WD = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  const STEP_MIN = 5;
  const LIMB = -0.27; // borde superior de la luna tocando el horizonte

  const S = {
    started: false,
    lat: null, lng: null, accuracy: null, locSource: "",
    R: null, // matriz dispositivo → tierra (Este, Norte, Arriba), suavizada
    lastOrientation: 0,
    manual: false,
    manualHeading: 90, manualPitch: 15,
    noCamera: false,
    offset: 0, fov: 66, uiScale: 100,
    U: 1, // escala de la interfaz (1 = 16px)
    live: true,
    nightBase: null, // fecha (a las 12:00) de la noche elegida
    pass: null, // { rise, set, top, points[] }
    selected: null, // Date elegida con el deslizador
    calibrating: false,
    toastTimer: 0,
  };

  // ---------- preferencias ----------
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem("moontrack") || "{}");
      if (typeof p.offset === "number") S.offset = p.offset;
      if (typeof p.fov === "number") S.fov = p.fov;
      if (typeof p.uiScale === "number") S.uiScale = p.uiScale;
      if (p.loc && typeof p.loc.lat === "number") S.savedLoc = p.loc;
    } catch (_) { /* sin almacenamiento: seguimos con valores por defecto */ }
  }
  function savePrefs() {
    try {
      localStorage.setItem("moontrack", JSON.stringify({
        offset: S.offset, fov: S.fov, uiScale: S.uiScale,
        loc: S.locSource === "gps" ? { lat: S.lat, lng: S.lng } : S.savedLoc,
      }));
    } catch (_) { /* nada */ }
  }

  // ---------- utilidades ----------
  const pad = (n) => String(n).padStart(2, "0");
  const fmtTime = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());
  const fmtDay = (d) => WD[d.getDay()] + " " + d.getDate();
  const norm180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  const dirVec = (azDeg, altDeg) => {
    const a = azDeg * rad, h = altDeg * rad;
    return [Math.cos(h) * Math.sin(a), Math.cos(h) * Math.cos(a), Math.sin(h)];
  };
  function fists(alt) {
    const n = Math.round(alt / 5) / 2; // un puño con el brazo estirado ≈ 10°
    if (n < 0.5) return "casi pegada al horizonte";
    const whole = Math.floor(n), half = n - whole >= 0.5;
    const txt = (whole ? whole : "") + (half ? "½" : "");
    return txt + (n <= 1 ? " puño" : " puños") + " sobre el horizonte";
  }
  function toast(msg, ms) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => (t.hidden = true), ms || 4500);
  }

  // ---------- tamaño de la interfaz ----------
  // Algunos celulares, abiertos "como app", dibujan la página como si la pantalla fuera más ancha
  // (y todo queda chiquito). Comparo con el ancho real de la pantalla y compenso.
  function applyScale() {
    const landscape = innerWidth > innerHeight;
    const sw = screen.width || innerWidth, sh = screen.height || innerHeight;
    const realW = landscape ? Math.max(sw, sh) : Math.min(sw, sh);
    const k = realW && innerWidth > realW * 1.2 ? innerWidth / realW : 1;
    const base = Math.max(15, Math.min(18, (innerWidth / k) * 0.039));
    const px = base * k * (S.uiScale / 100);
    document.documentElement.style.fontSize = px.toFixed(2) + "px";
    S.U = px / 16;
  }
  window.addEventListener("resize", applyScale);

  // ---------- orientación ----------
  function rotMatrix(alpha, beta, gamma) {
    const a = alpha * rad, b = beta * rad, g = gamma * rad;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    return [
      cA * cG - sA * sB * sG, -sA * cB, cA * sG + sA * sB * cG,
      sA * cG + cA * sB * sG, cA * cB, sA * sG - cA * sB * cG,
      -cB * sG, sB, cB * cG,
    ];
  }
  function manualMatrix() {
    const H = S.manualHeading * rad, P = S.manualPitch * rad;
    const cam = [Math.sin(H) * Math.cos(P), Math.cos(H) * Math.cos(P), Math.sin(P)];
    const z = [-cam[0], -cam[1], -cam[2]];
    const x = [Math.cos(H), -Math.sin(H), 0];
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  }
  function onOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    if (e.type === "deviceorientation" && !e.absolute) return; // sin norte real no sirve
    const M = rotMatrix(e.alpha, e.beta, e.gamma);
    if (!S.R) S.R = M;
    else for (let i = 0; i < 9; i++) S.R[i] += (M[i] - S.R[i]) * 0.25;
    S.lastOrientation = performance.now();
    if (S.manual) setManual(false);
  }
  function startOrientation() {
    if ("ondeviceorientationabsolute" in window) {
      window.addEventListener("deviceorientationabsolute", onOrientation);
    } else {
      window.addEventListener("deviceorientation", onOrientation);
    }
    setTimeout(() => {
      if (!S.lastOrientation) {
        setManual(true);
        toast("Este celu no me pasa la brújula. Mové el cielo arrastrando con el dedo.", 6500);
      }
    }, 2500);
  }
  function setManual(on) {
    S.manual = on;
    video.style.visibility = on || S.noCamera ? "hidden" : "visible";
    $("calibBox").hidden = on;
    $("offset").closest("label").hidden = on;
  }
  function currentR() {
    return S.manual || !S.R ? manualMatrix() : S.R;
  }
  const effOffset = () => (S.manual ? 0 : S.offset);

  // ---------- proyección ----------
  function frame() {
    const W = innerWidth, H = innerHeight;
    const vw = video.videoWidth, vh = video.videoHeight;
    let f;
    if (!S.manual && !S.noCamera && vw && vh) {
      const fv = Math.max(vw, vh) / 2 / Math.tan((S.fov * rad) / 2);
      f = fv * Math.max(W / vw, H / vh);
    } else {
      f = Math.max(W, H) / 2 / Math.tan((S.fov * rad) / 2);
    }
    let ang = 0;
    if (!S.manual) ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * rad;
    return { W, H, R: currentR(), f, cx: W / 2, cy: H / 2, ca: Math.cos(ang), sa: Math.sin(ang) };
  }
  function project(F, w) {
    const R = F.R;
    const dx = R[0] * w[0] + R[3] * w[1] + R[6] * w[2];
    const dy = R[1] * w[0] + R[4] * w[1] + R[7] * w[2];
    const dz = R[2] * w[0] + R[5] * w[1] + R[8] * w[2];
    const sx = dx * F.ca - dy * F.sa;
    const sy = dx * F.sa + dy * F.ca;
    const front = -dz;
    if (front <= 0.05) return { ok: false, sx, sy };
    return { ok: true, x: F.cx + (F.f * sx) / front, y: F.cy - (F.f * sy) / front, sx, sy };
  }
  // dirección real (azimut, altura) → vector en el marco que mide el celu
  const worldVec = (az, alt) => dirVec(az - effOffset(), alt);
  function unproject(F, x, y) {
    const sx = (x - F.cx) / F.f, sy = -(y - F.cy) / F.f;
    const dx = sx * F.ca + sy * F.sa, dy = -sx * F.sa + sy * F.ca, dz = -1;
    const R = F.R;
    const E = R[0] * dx + R[1] * dy + R[2] * dz;
    const N = R[3] * dx + R[4] * dy + R[5] * dz;
    const U = R[6] * dx + R[7] * dy + R[8] * dz;
    const n = Math.hypot(E, N, U);
    return { az: (Math.atan2(E, N) / rad + 360) % 360, alt: Math.asin(U / n) / rad };
  }
  function cameraPointing(F) {
    const R = F.R;
    const E = -R[2], N = -R[5], U = -R[8];
    return { az: (Math.atan2(E, N) / rad + effOffset() + 720) % 360, alt: Math.asin(Math.max(-1, Math.min(1, U))) / rad };
  }

  // ---------- cálculo de la pasada ----------
  function noonOf(d) {
    const x = new Date(d);
    x.setHours(12, 0, 0, 0);
    return x;
  }
  function liveNightBase(now) {
    const base = noonOf(now);
    if (now.getHours() < 12) base.setDate(base.getDate() - 1);
    return base;
  }
  function computePass() {
    if (S.lat == null) return;
    const W0 = S.nightBase.getTime(), W1 = W0 + 86400000;
    const from = W0 - 14 * 3600000, to = W1 + 14 * 3600000;
    const pts = [];
    for (let t = from; t <= to; t += STEP_MIN * 60000) {
      const d = new Date(t);
      const m = Astro.moonPosition(d, S.lat, S.lng);
      const s = Astro.sunPosition(d, S.lat, S.lng);
      pts.push({ t, alt: m.alt, az: m.az, sunAlt: s.alt });
    }
    // pasadas: tramos con la luna arriba del horizonte
    const passes = [];
    let cur = null;
    for (let i = 0; i < pts.length; i++) {
      const up = pts[i].alt > LIMB;
      if (up && !cur) cur = { i0: i };
      if (!up && cur) { cur.i1 = i - 1; passes.push(cur); cur = null; }
    }
    if (cur) { cur.i1 = pts.length - 1; passes.push(cur); }
    const now = Date.now();
    let best = null, bestScore = -1;
    for (const p of passes) {
      let dark = 0, inside = 0, hasNow = false;
      for (let i = p.i0; i <= p.i1; i++) {
        const q = pts[i];
        if (q.t >= W0 && q.t < W1) { inside++; if (q.sunAlt < -6) dark++; }
        if (Math.abs(q.t - now) <= STEP_MIN * 30000) hasNow = true;
      }
      const score = (S.live && hasNow ? 1e6 : 0) + dark * 1000 + inside;
      if (inside > 0 && score > bestScore) { best = p; bestScore = score; }
    }
    if (!best) { S.pass = null; return; }
    const lo = Math.max(0, best.i0 - 1), hi = Math.min(pts.length - 1, best.i1 + 1);
    const points = pts.slice(lo, hi + 1);
    const interp = (a, b) => a.t + ((LIMB - a.alt) / (b.alt - a.alt)) * (b.t - a.t);
    const rise = best.i0 > 0 ? new Date(interp(pts[best.i0 - 1], pts[best.i0])) : null;
    const set = best.i1 < pts.length - 1 ? new Date(interp(pts[best.i1], pts[best.i1 + 1])) : null;
    let top = points[0];
    for (const q of points) if (q.alt > top.alt) top = q;
    S.pass = {
      points, top,
      rise, set,
      riseAz: rise ? Astro.moonPosition(rise, S.lat, S.lng).az : null,
      setAz: set ? Astro.moonPosition(set, S.lat, S.lng).az : null,
      start: rise || new Date(points[0].t),
      end: set || new Date(points[points.length - 1].t),
    };
    const span = Math.round((S.pass.end - S.pass.start) / 60000);
    const slider = $("slider");
    slider.max = String(span);
    if (S.live) {
      setSelected(new Date());
    } else {
      // por defecto: el momento más alto de noche, o el más alto en general
      let pick = null;
      for (const q of points) if (q.sunAlt < -6 && (!pick || q.alt > pick.alt)) pick = q;
      setSelected(new Date((pick || top).t));
    }
  }
  function setSelected(d) {
    S.selected = d;
    if (S.pass) {
      const v = Math.round((d - S.pass.start) / 60000);
      $("slider").value = String(Math.max(0, Math.min(+$("slider").max, v)));
    }
    renderPanel();
  }

  // ---------- panel ----------
  function eventText(d, az, elB, elE) {
    if (!d) { elB.textContent = "—"; elE.textContent = ""; return; }
    elB.textContent = fmtTime(d);
    const sameDay = d.toDateString() === S.nightBase.toDateString();
    elE.textContent = (az != null ? Astro.compassPoint(az) : "") + (sameDay ? "" : " · " + WD[d.getDay()]);
  }
  function renderPanel() {
    const d = S.selected;
    if (!d) return;
    $("timeLabel").innerHTML = "";
    $("timeLabel").append(fmtTime(d));
    const small = document.createElement("small");
    small.textContent = (S.live ? "ahora · " : "") + fmtDay(d);
    $("timeLabel").append(small);

    const line = $("nowLine");
    line.textContent = "";
    if (S.lat == null) { line.textContent = "Esperando tu ubicación…"; return; }
    const m = Astro.moonPosition(d, S.lat, S.lng);
    const ill = Astro.moonIllumination(d);
    const lead = S.live ? "Ahora la luna está" : "A las " + fmtTime(d) + " la luna está";
    if (m.alt > LIMB) {
      const dir = Astro.compassPoint(m.az);
      line.append(lead + " al ");
      const b1 = document.createElement("b"); b1.textContent = dir + " (" + Math.round(m.az) + "°)";
      line.append(b1, ", a ");
      const b2 = document.createElement("b"); b2.textContent = Math.max(0, Math.round(m.alt)) + "°";
      line.append(b2, " de altura (" + fists(m.alt) + ").");
    } else {
      line.append(lead + " bajo el horizonte.");
      if (S.pass && S.pass.rise && S.pass.rise > d) line.append(" Sale a las " + fmtTime(S.pass.rise) + ".");
    }
    line.append(" " + Astro.phaseName(ill.phase) + ", " + Math.round(ill.fraction * 100) + "% iluminada.");

    const p = S.pass;
    eventText(p && p.rise, p && p.riseAz, $("fRise"), $("fRiseDir"));
    if (p) {
      $("fTop").textContent = fmtTime(new Date(p.top.t));
      $("fTopDir").textContent = Math.round(p.top.alt) + "° " + Astro.compassPoint(p.top.az);
    }
    eventText(p && p.set, p && p.setAz, $("fSet"), $("fSetDir"));
  }

  // ---------- dibujo ----------
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    if (sky.width !== w || sky.height !== h) { sky.width = w; sky.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function drawMoon(x, y, r, fraction, litAngle) {
    ctx.save();
    ctx.translate(x, y);
    const glow = ctx.createRadialGradient(0, 0, r * 0.8, 0, 0, r * 3);
    glow.addColorStop(0, "rgba(244,233,200,0.35)");
    glow.addColorStop(1, "rgba(244,233,200,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0, 0, r * 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#2a2f45";
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    ctx.rotate(litAngle);
    const k = Math.max(0, Math.min(1, fraction));
    const ex = r * (1 - 2 * k);
    ctx.fillStyle = "#f4e9c8";
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    if (ex >= 0) ctx.ellipse(0, 0, Math.abs(ex), r, 0, Math.PI / 2, -Math.PI / 2, true);
    else ctx.ellipse(0, 0, Math.abs(ex), r, 0, Math.PI / 2, (3 * Math.PI) / 2, false);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = "rgba(244,233,200,0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, r + 0.5, 0, Math.PI * 2); ctx.stroke();
  }
  function label(text, x, y, color, size, align) {
    ctx.font = "600 " + Math.round((size || 13) * S.U) + "px Inter, system-ui, sans-serif";
    ctx.textAlign = align || "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3.5 * S.U;
    ctx.strokeStyle = "rgba(7,11,22,0.85)";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
  function polyline(F, vecs, style) {
    ctx.beginPath();
    let pen = false, prev = null;
    for (const w of vecs) {
      const p = project(F, w);
      if (p.ok && prev && Math.hypot(p.x - prev.x, p.y - prev.y) < F.W * 1.5) ctx.lineTo(p.x, p.y);
      else if (p.ok) ctx.moveTo(p.x, p.y);
      pen = p.ok;
      prev = pen ? p : null;
    }
    Object.assign(ctx, style);
    ctx.stroke();
  }
  function draw() {
    resizeCanvas();
    const F = frame();
    ctx.clearRect(0, 0, F.W, F.H);
    const showSkyArt = S.manual || S.noCamera;
    if (showSkyArt) {
      const g = ctx.createLinearGradient(0, 0, 0, F.H);
      g.addColorStop(0, "#050816"); g.addColorStop(1, "#18224a");
      ctx.fillStyle = g; ctx.fillRect(0, 0, F.W, F.H);
      const hz = project(F, dirVec(S.manualHeading, 0));
      if (hz.ok && hz.y < F.H) { ctx.fillStyle = "#0b0f1c"; ctx.fillRect(0, Math.max(0, hz.y), F.W, F.H); }
    }

    // horizonte y puntos cardinales
    const hzVecs = [];
    for (let az = 0; az <= 360; az += 2) hzVecs.push(worldVec(az, 0));
    ctx.setLineDash([]);
    polyline(F, hzVecs, { strokeStyle: "rgba(238,241,250,0.55)", lineWidth: 1.5 * S.U });
    const cards = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
    cards.forEach((c, i) => {
      const p = project(F, worldVec(i * 45, 0));
      if (!p.ok || p.x < -40 || p.x > F.W + 40 || p.y < -40 || p.y > F.H + 40) return;
      ctx.strokeStyle = "rgba(238,241,250,0.8)"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(p.x, p.y - 7); ctx.lineTo(p.x, p.y + 7); ctx.stroke();
      label(c, p.x, p.y - 20 * S.U, c.length === 1 ? "#eef1fa" : "#9aa5c4", c.length === 1 ? 18 : 14);
    });

    const pass = S.pass;
    if (pass && S.lat != null) {
      // camino: sólido de noche, punteado de día
      const pts = pass.points;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (Math.max(a.alt, b.alt) < LIMB - 1) continue;
        const pa = project(F, worldVec(a.az, a.alt)), pb = project(F, worldVec(b.az, b.alt));
        if (!pa.ok || !pb.ok) continue;
        const night = (a.sunAlt + b.sunAlt) / 2 < -6;
        ctx.setLineDash(night ? [] : [6 * S.U, 6 * S.U]);
        ctx.strokeStyle = night ? "rgba(255,212,121,0.95)" : "rgba(127,178,255,0.8)";
        ctx.lineWidth = (night ? 3 : 2) * S.U;
        ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
      }
      ctx.setLineDash([]);
      // marcas de cada hora
      const firstHour = new Date(pass.start); firstHour.setMinutes(60, 0, 0);
      for (let t = firstHour.getTime(); t < pass.end.getTime(); t += 3600000) {
        const m = Astro.moonPosition(new Date(t), S.lat, S.lng);
        if (m.alt < 0) continue;
        const p = project(F, worldVec(m.az, m.alt));
        if (!p.ok || p.x < -20 || p.x > F.W + 20 || p.y < -20 || p.y > F.H + 20) continue;
        ctx.fillStyle = "#ffd479";
        ctx.beginPath(); ctx.arc(p.x, p.y, 4 * S.U, 0, Math.PI * 2); ctx.fill();
        label(pad(new Date(t).getHours()) + "h", p.x + 8 * S.U, p.y - 12 * S.U, "#ffd479", 12, "left");
      }
    }

    // la luna en la hora elegida
    if (S.selected && S.lat != null) {
      const d = S.selected;
      const m = Astro.moonPosition(d, S.lat, S.lng);
      const s = Astro.sunPosition(d, S.lat, S.lng);
      const ill = Astro.moonIllumination(d);
      const mv = worldVec(m.az, m.alt);
      const p = project(F, mv);
      const onScreen = p.ok && p.x > 0 && p.x < F.W && p.y > 0 && p.y < F.H;
      if (onScreen) {
        const sv = worldVec(s.az, s.alt);
        const dot = sv[0] * mv[0] + sv[1] * mv[1] + sv[2] * mv[2];
        const tv = [sv[0] - dot * mv[0], sv[1] - dot * mv[1], sv[2] - dot * mv[2]];
        const tn = Math.hypot(tv[0], tv[1], tv[2]) || 1;
        const p2 = project(F, [mv[0] + (0.02 * tv[0]) / tn, mv[1] + (0.02 * tv[1]) / tn, mv[2] + (0.02 * tv[2]) / tn]);
        const litAngle = p2.ok ? Math.atan2(p2.y - p.y, p2.x - p.x) : 0;
        drawMoon(p.x, p.y, 15 * S.U, ill.fraction, litAngle);
        label(fmtTime(d), p.x, p.y + 32 * S.U, "#f4e9c8", 13);
      } else if (m.alt > LIMB) {
        drawPointer(F, p, m);
      }
    }
    updateHeading(F);
    requestAnimationFrame(draw);
  }
  function drawPointer(F, p, m) {
    let vx = p.sx, vy = -p.sy;
    const n = Math.hypot(vx, vy);
    if (n < 1e-6) { vx = 0; vy = 1; } else { vx /= n; vy /= n; }
    const mx = F.W / 2 - 46 * S.U, my = F.H / 2 - 46 * S.U;
    const top = 96 * S.U, bottom = $("sheet").offsetHeight + 30; // no taparse con la hoja ni el título
    const k = Math.min(Math.abs(mx / (vx || 1e-6)), Math.abs(my / (vy || 1e-6)));
    let x = F.cx + vx * k, y = F.cy + vy * k;
    y = Math.max(top, Math.min(F.H - bottom, y));
    const ang = Math.atan2(vy, vx);
    ctx.save();
    ctx.translate(x, y); ctx.rotate(ang); ctx.scale(S.U, S.U);
    ctx.fillStyle = "#f4e9c8";
    ctx.beginPath(); ctx.moveTo(18, 0); ctx.lineTo(-10, -12); ctx.lineTo(-4, 0); ctx.lineTo(-10, 12); ctx.closePath(); ctx.fill();
    ctx.restore();
    const cam = cameraPointing(F);
    const daz = norm180(m.az - cam.az);
    let msg;
    if (Math.abs(daz) > 25) msg = (daz > 0 ? "Girá a la derecha " : "Girá a la izquierda ") + Math.round(Math.abs(daz)) + "°";
    else msg = m.alt > cam.alt ? "Levantá el celu" : "Bajá el celu";
    ctx.font = "600 " + Math.round(14 * S.U) + "px Inter, system-ui, sans-serif";
    const half = ctx.measureText(msg).width / 2 + 10;
    const lx = Math.max(half, Math.min(F.W - half, x - vx * 40 * S.U));
    const ly = Math.max(top, Math.min(F.H - bottom, y - vy * 40 * S.U));
    label(msg, lx, ly, "#f4e9c8", 14);
  }
  let lastHeadingText = "";
  function updateHeading(F) {
    const el = $("heading");
    let txt;
    if (!S.manual && !S.R) txt = "<b>—</b><small>buscando brújula…</small>";
    else {
      const c = cameraPointing(F);
      txt = "<b>" + Astro.compassPoint(c.az) + " " + Math.round(c.az) + "°</b><small>" +
        (S.manual ? "arrastrá para mirar" : "inclinación " + Math.round(c.alt) + "°") + "</small>";
    }
    if (txt !== lastHeadingText) { el.innerHTML = txt; lastHeadingText = txt; }
  }

  // ---------- cámara, ubicación ----------
  async function startCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play().catch(() => {});
    } catch (err) {
      S.noCamera = true;
      setManual(S.manual);
      toast("Sin cámara: te dibujo el cielo. Podés dar permiso de cámara desde el candado de la barra de direcciones.", 6500);
    }
  }
  function setLocation(lat, lng, source, accuracy) {
    S.lat = lat; S.lng = lng; S.locSource = source; S.accuracy = accuracy || null;
    if (source === "gps") S.savedLoc = { lat, lng };
    savePrefs();
    $("locLine").textContent = "Ubicación: " + lat.toFixed(3) + ", " + lng.toFixed(3) +
      (source === "gps" ? (accuracy ? " (±" + Math.round(accuracy) + " m)" : "") : source === "guardada" ? " (la última que guardé)" : " (Buenos Aires, por defecto)");
    computePass();
  }
  function getLocation() {
    if (!navigator.geolocation) return locationFallback();
    navigator.geolocation.getCurrentPosition(
      (pos) => setLocation(pos.coords.latitude, pos.coords.longitude, "gps", pos.coords.accuracy),
      () => locationFallback(),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }
    );
  }
  function locationFallback() {
    if (S.savedLoc) {
      setLocation(S.savedLoc.lat, S.savedLoc.lng, "guardada");
      toast("No pude leer tu ubicación ahora. Uso la última que tenía guardada.");
    } else {
      setLocation(BUENOS_AIRES.lat, BUENOS_AIRES.lng, "default");
      toast("No pude saber dónde estás, así que uso Buenos Aires. Dame permiso de ubicación para que sea exacto.", 7000);
    }
  }
  let wakeLock = null;
  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock.request("screen"); } catch (_) { /* opcional */ }
  }

  // ---------- foto ----------
  function takePhoto() {
    const c = document.createElement("canvas");
    c.width = sky.width; c.height = sky.height;
    const g = c.getContext("2d");
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!S.manual && !S.noCamera && vw) {
      const s = Math.max(c.width / vw, c.height / vh);
      g.drawImage(video, (c.width - vw * s) / 2, (c.height - vh * s) / 2, vw * s, vh * s);
    } else {
      g.fillStyle = "#070b16"; g.fillRect(0, 0, c.width, c.height);
    }
    g.drawImage(sky, 0, 0);
    const dpr = (c.width / innerWidth) * S.U;
    const band = 64 * dpr;
    g.fillStyle = "rgba(7,11,22,0.78)";
    g.fillRect(0, c.height - band, c.width, band);
    g.fillStyle = "#eef1fa";
    g.font = "600 " + 15 * dpr + "px Inter, system-ui, sans-serif";
    g.textBaseline = "middle"; g.textAlign = "left";
    const d = S.selected || new Date();
    g.fillText("MoonTrack · " + fmtDay(d) + " " + fmtTime(d), 16 * dpr, c.height - band + 22 * dpr);
    g.fillStyle = "#9aa5c4";
    g.font = "400 " + 13 * dpr + "px Inter, system-ui, sans-serif";
    const p = S.pass;
    const sub = p ? "Sale " + (p.rise ? fmtTime(p.rise) : "—") + " · Más alta " + fmtTime(new Date(p.top.t)) + " (" + Math.round(p.top.alt) + "°) · Se pone " + (p.set ? fmtTime(p.set) : "—") : "";
    g.fillText(sub, 16 * dpr, c.height - band + 44 * dpr);
    c.toBlob((blob) => {
      if (!blob) return toast("No pude armar la foto.");
      const name = "moontrack-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + ".jpg";
      const file = new File([blob], name, { type: "image/jpeg" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: "MoonTrack" }).catch(() => {});
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast("Foto guardada en Descargas.");
      }
    }, "image/jpeg", 0.9);
  }

  // ---------- interacción ----------
  function chooseNight(kind, value) {
    document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", "false"));
    if (kind === "live") {
      S.live = true;
      $("chipNow").setAttribute("aria-pressed", "true");
      S.nightBase = liveNightBase(new Date());
    } else {
      S.live = false;
      if (kind === "offset") {
        const d = noonOf(new Date());
        d.setDate(d.getDate() + value);
        S.nightBase = d;
        document.querySelector('.chip[data-offset="' + value + '"]').setAttribute("aria-pressed", "true");
      } else {
        const [y, mo, da] = value.split("-").map(Number);
        S.nightBase = new Date(y, mo - 1, da, 12, 0, 0, 0);
        $("chipDate").setAttribute("aria-pressed", "true");
      }
    }
    computePass();
  }
  function bind() {
    $("btnStart").addEventListener("click", start);
    $("chipNow").addEventListener("click", () => chooseNight("live"));
    document.querySelectorAll(".chip[data-offset]").forEach((c) =>
      c.addEventListener("click", () => chooseNight("offset", +c.dataset.offset))
    );
    $("dateInput").addEventListener("change", (e) => e.target.value && chooseNight("date", e.target.value));
    $("slider").addEventListener("input", (e) => {
      if (!S.pass) return;
      if (S.live) { S.live = false; $("chipNow").setAttribute("aria-pressed", "false"); }
      setSelected(new Date(S.pass.start.getTime() + +e.target.value * 60000));
    });
    $("btnPhoto").addEventListener("click", takePhoto);
    $("btnSettings").addEventListener("click", () => { $("settings").hidden = false; });
    $("btnClose").addEventListener("click", () => { $("settings").hidden = true; });
    $("offset").addEventListener("input", (e) => { S.offset = +e.target.value; syncSettings(); savePrefs(); });
    $("uiScale").addEventListener("input", (e) => { S.uiScale = +e.target.value; applyScale(); syncSettings(); savePrefs(); });
    $("fov").addEventListener("input", (e) => { S.fov = +e.target.value; syncSettings(); savePrefs(); });
    $("btnReset").addEventListener("click", () => { S.offset = 0; S.fov = 66; S.uiScale = 100; applyScale(); syncSettings(); savePrefs(); });
    $("btnLoc").addEventListener("click", () => { toast("Buscando tu ubicación…"); getLocation(); });
    $("btnCalib").addEventListener("click", () => {
      const m = S.lat != null && Astro.moonPosition(new Date(), S.lat, S.lng);
      if (!m || m.alt < 2) return toast("La luna no está a la vista ahora. Probá con la corrección de brújula a mano.");
      $("settings").hidden = true;
      S.calibrating = true;
      $("calib").hidden = false;
      chooseNight("live");
    });
    $("calibCancel").addEventListener("click", () => { S.calibrating = false; $("calib").hidden = true; });

    // arrastrar (modo sin brújula) y tocar (calibrar)
    const stage = $("stage");
    let drag = null;
    stage.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }; });
    stage.addEventListener("pointermove", (e) => {
      if (!drag || !S.manual) return;
      const k = S.fov / innerWidth;
      S.manualHeading = (S.manualHeading - (e.clientX - drag.x) * k + 360) % 360;
      S.manualPitch = Math.max(-20, Math.min(85, S.manualPitch + (e.clientY - drag.y) * k));
      drag.x = e.clientX; drag.y = e.clientY;
    });
    stage.addEventListener("pointerup", (e) => {
      const tap = drag && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 10;
      drag = null;
      if (tap && S.calibrating) calibrateAt(e.clientX, e.clientY);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && S.started) keepAwake();
    });
  }
  function calibrateAt(x, y) {
    const F = frame();
    const tapped = unproject(F, x, y); // azimut medido por el celu
    const m = Astro.moonPosition(new Date(), S.lat, S.lng);
    S.offset = Math.round(norm180(m.az - tapped.az));
    S.calibrating = false;
    $("calib").hidden = true;
    syncSettings(); savePrefs();
    toast("Listo, corregí la brújula " + (S.offset > 0 ? "+" : "") + S.offset + "°.");
  }
  function syncSettings() {
    $("offset").value = String(S.offset);
    $("offsetOut").textContent = (S.offset > 0 ? "+" : "") + S.offset + "°";
    $("fov").value = String(S.fov);
    $("fovOut").textContent = S.fov + "°";
    $("uiScale").value = String(S.uiScale);
    $("uiScaleOut").textContent = S.uiScale + "%";
  }

  function start() {
    if (S.started) return;
    S.started = true;
    $("intro").hidden = true;
    keepAwake();
    startOrientation();
    startCamera();
    getLocation();
    setInterval(() => {
      if (!S.live) return;
      const base = liveNightBase(new Date());
      if (!S.nightBase || base.getTime() !== S.nightBase.getTime()) { S.nightBase = base; computePass(); }
      else setSelected(new Date());
    }, 30000);
  }

  // ---------- instalar como app ----------
  let installEvent = null;
  const isStandalone = () =>
    matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches || navigator.standalone === true;
  function showInstallButtons() {
    const show = !isStandalone();
    $("btnInstall").hidden = !show;
    $("btnInstallIntro").hidden = !show;
  }
  function installSteps() {
    const ua = navigator.userAgent;
    const menu = (icon, item) => ["Tocá <b>" + icon + "</b>", "Elegí <b>" + item + "</b>", "Confirmá con <b>Agregar</b> o <b>Instalar</b>"];
    if (/EdgA\//.test(ua)) return { name: "Edge", steps: menu("⋯ (abajo, en el medio)", "Agregar al teléfono"), chrome: true };
    if (/SamsungBrowser/.test(ua)) return { name: "Samsung Internet", steps: menu("≡ (abajo a la derecha)", "Agregar página a → Pantalla de inicio"), chrome: true };
    if (/Firefox\//.test(ua)) return { name: "Firefox", steps: menu("⋮", "Instalar"), chrome: true };
    if (/iPhone|iPad/.test(ua)) return { name: "Safari", steps: menu("el botón Compartir (cuadrado con flecha)", "Agregar a inicio"), chrome: false };
    if (/Chrome\//.test(ua)) return { name: "Chrome", steps: menu("⋮ (arriba a la derecha)", "Agregar a la pantalla principal"), chrome: false };
    return { name: "", steps: ["Abrí el menú del navegador", "Buscá <b>Agregar a la pantalla de inicio</b> o <b>Instalar</b>"], chrome: /Android/.test(ua) };
  }
  async function install() {
    if (installEvent) {
      installEvent.prompt();
      const { outcome } = await installEvent.userChoice.catch(() => ({ outcome: "dismissed" }));
      installEvent = null;
      if (outcome === "accepted") { toast("¡Listo! Ya tenés MoonTrack en la pantalla de inicio."); $("btnInstall").hidden = true; $("btnInstallIntro").hidden = true; }
      return;
    }
    const info = installSteps();
    $("installIntro").textContent = (info.name ? "En " + info.name + " se hace" : "Se hace") + " desde el menú del navegador:";
    const ol = $("installSteps");
    ol.innerHTML = info.steps.map((t) => "<li>" + t + "</li>").join("");
    const oc = $("openChrome");
    oc.hidden = !info.chrome;
    if (info.chrome) oc.href = "intent://" + location.host + "/#Intent;scheme=https;package=com.android.chrome;end";
    $("installHelp").hidden = false;
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; showInstallButtons(); });
  window.addEventListener("appinstalled", () => { $("btnInstall").hidden = true; $("btnInstallIntro").hidden = true; });
  $("btnInstall").addEventListener("click", install);
  $("btnInstallIntro").addEventListener("click", install);
  $("installClose").addEventListener("click", () => { $("installHelp").hidden = true; });
  showInstallButtons();
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  loadPrefs();
  applyScale();
  syncSettings();
  S.nightBase = liveNightBase(new Date());
  bind();
  requestAnimationFrame(draw);

  // para pruebas automáticas
  window.__moontrack = { S, setLocation, onOrientation, rotMatrix };
})();
