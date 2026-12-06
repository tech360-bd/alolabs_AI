/**
 * ALO Live Scene — canvas renderer.
 *
 * Draws the backdrop, the 2D character (lip-sync, emotion, idle motion, beat-synced
 * dance) and the on-canvas overlays (captions, tagline, name tag, logo, LIVE badge,
 * equaliser). Everything is vector drawing on a 2D canvas: no video files, no GPU,
 * a few kilobytes of code.
 *
 * The layering idea (base + blink + mouth states driven by the audio energy) follows the
 * Light2D client renderer of datascale-ai/opentalking (Apache-2.0). See NOTICE.md.
 */
import { clamp, lerp, shade } from './core.js';

const TAU = Math.PI * 2;
export const FONT_STACK = '"Inter", "Noto Sans Bengali", system-ui, sans-serif';

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Blink amount 0..1 for a time in seconds (single blink, occasional double blink). */
export function blinkAt(t) {
  const local = t % 3.7;
  if (local < 0.16) return Math.sin((local / 0.16) * Math.PI);
  const second = (t + 1.3) % 8.5;
  if (second < 0.14) return Math.sin((second / 0.14) * Math.PI);
  return 0;
}

export function layoutFor(width, height) {
  if (width <= height) {
    const s = Math.min(width / 720, height / 1280);
    return {
      portrait: true,
      scale: s,
      cx: width / 2,
      cy: height * 0.41,
      textX: width / 2,
      textW: width - 70 * s,
      taglineY: height * 0.15,
      nameX: 40 * s,
      nameY: height * 0.715,
      capBottom: height - 44 * s,
      logoSize: 132 * s,
      logoX: width - 172 * s,
      logoY: 40 * s,
      eqY: height - 14 * s,
      fontScale: s,
    };
  }
  const s = height / 720;
  return {
    portrait: false,
    scale: s * 0.74,
    cx: width * 0.25,
    cy: height * 0.4,
    textX: width * 0.72,
    textW: width * 0.5,
    taglineY: height * 0.2,
    nameX: width * 0.5,
    nameY: height * 0.55,
    capBottom: height - 40 * s,
    logoSize: 120 * s,
    logoX: width - 160 * s,
    logoY: 32 * s,
    eqY: height - 14 * s,
    fontScale: s,
  };
}

// ---------------------------------------------------------------------------
// Backdrop
// ---------------------------------------------------------------------------

function drawBackdrop(ctx, W, H, s, L) {
  if (s.backdrop) {
    const img = s.backdrop;
    const zoom = 1.05 + 0.03 * Math.sin(s.t * 0.21);
    const k = Math.max(W / img.width, H / img.height) * zoom;
    const dw = img.width * k;
    const dh = img.height * k;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(0, 0, W, H);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, shade(s.brand, 0.8));
    g.addColorStop(1, '#ffffff');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  ctx.save();
  for (let i = 0; i < 5; i += 1) {
    const a = i * 1.7 + 0.4;
    const x = W * (0.12 + 0.76 * (0.5 + 0.5 * Math.sin(s.t * 0.11 + a)));
    const y = H * (0.1 + 0.72 * (0.5 + 0.5 * Math.cos(s.t * 0.09 + a * 1.3)));
    const r = (70 + i * 34) * L.fontScale * (1 + 0.12 * s.pulse * (s.musicOn ? 1 : 0.3));
    ctx.globalAlpha = s.backdrop ? 0.07 : 0.1 + 0.03 * i;
    ctx.fillStyle = i % 2 ? shade(s.brand, 0.3) : s.brand;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  if (s.musicOn && s.pulse > 0.03) {
    ctx.save();
    ctx.strokeStyle = s.brand;
    ctx.globalAlpha = 0.32 * s.pulse;
    ctx.lineWidth = 10 * L.fontScale;
    ctx.beginPath();
    ctx.arc(L.cx, L.cy, (250 + (1 - s.pulse) * 230) * L.scale, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Character
// ---------------------------------------------------------------------------

function facePath(ctx, k) {
  ctx.beginPath();
  ctx.moveTo(0, -172 * k);
  ctx.bezierCurveTo(95 * k, -172 * k, 152 * k, -110 * k, 152 * k, -20 * k);
  ctx.bezierCurveTo(152 * k, 80 * k, 95 * k, 172 * k, 0, 172 * k);
  ctx.bezierCurveTo(-95 * k, 172 * k, -152 * k, 80 * k, -152 * k, -20 * k);
  ctx.bezierCurveTo(-152 * k, -110 * k, -95 * k, -172 * k, 0, -172 * k);
  ctx.closePath();
}

function drawBust(ctx, c, brand, pulse) {
  const outfit = c.outfitStyle === 'robot' ? c.body : brand;

  // Neck
  ctx.fillStyle = c.outfitStyle === 'robot' ? shade(c.body, -0.2) : shade(c.skin, -0.14);
  roundRect(ctx, -48, 110, 96, 230, 40);
  ctx.fill();

  // Torso
  ctx.fillStyle = outfit;
  ctx.beginPath();
  ctx.moveTo(-340, 900);
  ctx.lineTo(-340, 520);
  ctx.bezierCurveTo(-340, 400, -250, 330, -130, 300);
  ctx.lineTo(130, 300);
  ctx.bezierCurveTo(250, 330, 340, 400, 340, 520);
  ctx.lineTo(340, 900);
  ctx.closePath();
  ctx.fill();

  if (c.outfitStyle === 'blazer') {
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(-72, 300);
    ctx.lineTo(72, 300);
    ctx.lineTo(0, 530);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade(outfit, -0.24);
    ctx.beginPath();
    ctx.moveTo(-72, 300);
    ctx.lineTo(-126, 332);
    ctx.lineTo(-12, 572);
    ctx.lineTo(0, 530);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(72, 300);
    ctx.lineTo(126, 332);
    ctx.lineTo(12, 572);
    ctx.lineTo(0, 530);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(170, 470, 13, 0, TAU);
    ctx.fill();
  } else if (c.outfitStyle === 'shirt') {
    ctx.fillStyle = shade(outfit, 0.2);
    ctx.beginPath();
    ctx.moveTo(-80, 288);
    ctx.lineTo(-8, 352);
    ctx.lineTo(-72, 404);
    ctx.lineTo(-124, 330);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(80, 288);
    ctx.lineTo(8, 352);
    ctx.lineTo(72, 404);
    ctx.lineTo(124, 330);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = shade(outfit, -0.22);
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, 352);
    ctx.lineTo(0, 900);
    ctx.stroke();
    ctx.fillStyle = shade(outfit, 0.35);
    for (let y = 440; y < 880; y += 110) {
      ctx.beginPath();
      ctx.arc(0, y, 7, 0, TAU);
      ctx.fill();
    }
  } else if (c.outfitStyle === 'kurta') {
    ctx.strokeStyle = shade(outfit, -0.28);
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-74, 304);
    ctx.quadraticCurveTo(0, 404, 74, 304);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, 356);
    ctx.lineTo(0, 640);
    ctx.stroke();
    ctx.fillStyle = c.accent;
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.arc(0, 410 + i * 62, 7, 0, TAU);
      ctx.fill();
    }
  } else if (c.outfitStyle === 'robot') {
    ctx.fillStyle = '#0f172a';
    roundRect(ctx, -124, 430, 248, 150, 26);
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 6;
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.moveTo(-84, 466 + i * 28);
      ctx.lineTo(84, 466 + i * 28);
      ctx.stroke();
    }
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.arc(0, 366, 15 + 3 * pulse, 0, TAU);
    ctx.fill();
  }

  if (c.hairStyle === 'scarf') {
    // Scarf drape over the shoulders (static, so the head can tilt freely).
    ctx.fillStyle = brand;
    ctx.beginPath();
    ctx.moveTo(-150, 228);
    ctx.bezierCurveTo(-218, 300, -252, 380, -262, 480);
    ctx.lineTo(262, 480);
    ctx.bezierCurveTo(252, 380, 218, 300, 150, 228);
    ctx.quadraticCurveTo(0, 306, -150, 228);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = shade(brand, -0.18);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-150, 300);
    ctx.quadraticCurveTo(0, 392, 150, 300);
    ctx.stroke();
  }
}

function drawEyes(ctx, c, e, s) {
  const blink = clamp(s.blink || 0, 0, 1);
  const smile = e.eyeSmile;
  const open = clamp(1 - blink, 0.07, 1);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 64, -16);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(0, 0, 27, 23 * open, 0, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, 27, 23 * open, 0, 0, TAU);
    ctx.clip();
    const lookX = s.lookX || 0;
    const lookY = s.lookY || 0;
    ctx.fillStyle = c.eyes;
    ctx.beginPath();
    ctx.arc(lookX, lookY + 1, 15, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#0b0b0b';
    ctx.beginPath();
    ctx.arc(lookX, lookY + 1, 7.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(lookX - 5, lookY - 5, 4, 0, TAU);
    ctx.fill();
    if (smile > 0.02) {
      // Lower lid rises with a smile.
      ctx.fillStyle = c.skin;
      ctx.beginPath();
      ctx.ellipse(0, 31 - smile * 14, 36, 20, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    ctx.strokeStyle = shade(c.hair, 0.06);
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, 28, 24 * open, 0, Math.PI * 1.08, Math.PI * 1.92);
    ctx.stroke();
    ctx.restore();
  }
}

function drawBrows(ctx, c, e) {
  ctx.strokeStyle = shade(c.hair, 0.08);
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 64, -66 - e.browLift);
    ctx.rotate((side * -e.browAngle * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(-30, 0);
    ctx.quadraticCurveTo(0, -8, 30, 0);
    ctx.stroke();
    ctx.restore();
  }
}

function drawMouth(ctx, c, e, s) {
  const o = clamp(s.openness || 0, 0, 1);
  const curve = e.mouthCurve;
  const my = 98;
  const w = lerp(60, 48, o);
  const cornerY = my - curve * 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (o < 0.05) {
    ctx.strokeStyle = c.lips;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(-w, cornerY);
    ctx.quadraticCurveTo(0, my + curve * 26, w, cornerY);
    ctx.stroke();
    return;
  }

  const drop = 10 + o * 62;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(-w, cornerY);
    ctx.quadraticCurveTo(0, my - 8 * o + curve * 4, w, cornerY);
    ctx.bezierCurveTo(w * 0.92, cornerY + drop * 1.25, -w * 0.92, cornerY + drop * 1.25, -w, cornerY);
    ctx.closePath();
  };
  path();
  ctx.fillStyle = '#4a1420';
  ctx.fill();

  ctx.save();
  path();
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-w, cornerY - 14, w * 2, 14 + Math.min(14, o * 26));
  if (o > 0.3) {
    ctx.fillStyle = '#e0667a';
    ctx.beginPath();
    ctx.ellipse(0, cornerY + drop * 0.95, w * 0.62, drop * 0.45, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  path();
  ctx.strokeStyle = c.lips;
  ctx.lineWidth = 6;
  ctx.stroke();
}

function drawBlush(ctx, e) {
  for (const side of [-1, 1]) {
    const g = ctx.createRadialGradient(side * 100, 52, 2, side * 100, 52, 42);
    g.addColorStop(0, `rgba(240, 90, 110, ${0.5 * e.blush})`);
    g.addColorStop(1, 'rgba(240, 90, 110, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(side * 100, 52, 42, 0, TAU);
    ctx.fill();
  }
}

function drawGlasses(ctx) {
  ctx.strokeStyle = '#1f2937';
  ctx.lineWidth = 6;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  for (const side of [-1, 1]) {
    roundRect(ctx, side * 64 - 42, -46, 84, 62, 24);
    ctx.fill();
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-22, -18);
  ctx.quadraticCurveTo(0, -28, 22, -18);
  ctx.stroke();
}

function drawRobotHead(ctx, c, s) {
  const blink = clamp(s.blink || 0, 0, 1);
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -150);
  ctx.lineTo(0, -204);
  ctx.stroke();
  ctx.fillStyle = c.accent;
  ctx.beginPath();
  ctx.arc(0, -212, 16 + 6 * (s.pulse || 0), 0, TAU);
  ctx.fill();

  ctx.fillStyle = shade(c.body, -0.2);
  roundRect(ctx, -198, -44, 44, 92, 18);
  ctx.fill();
  roundRect(ctx, 154, -44, 44, 92, 18);
  ctx.fill();

  ctx.fillStyle = c.body;
  roundRect(ctx, -166, -160, 332, 300, 72);
  ctx.fill();

  ctx.fillStyle = '#0b1220';
  roundRect(ctx, -130, -120, 260, 210, 46);
  ctx.fill();

  for (const side of [-1, 1]) {
    ctx.fillStyle = c.accent;
    const h = Math.max(6, 60 * (1 - blink));
    roundRect(ctx, side * 58 - 24, -22 - h / 2, 48, h, 18);
    ctx.fill();
  }

  const bars = 7;
  for (let i = 0; i < bars; i += 1) {
    const amp = 0.2 + 0.8 * Math.abs(Math.sin(s.t * 9 + i * 1.3)) * (s.openness || 0) + 0.14 * (s.pulse || 0);
    const h = 8 + 46 * clamp(amp, 0, 1);
    ctx.fillStyle = '#f8fafc';
    roundRect(ctx, -66 + i * 20, 44 - h / 2, 12, h, 6);
    ctx.fill();
  }
}

function drawHead(ctx, c, e, s) {
  if (c.hairStyle === 'robot') {
    drawRobotHead(ctx, c, s);
    return;
  }

  // Hair or scarf behind the face.
  ctx.fillStyle = c.hairStyle === 'scarf' ? s.brand : c.hair;
  if (c.hairStyle === 'long') {
    ctx.beginPath();
    ctx.moveTo(0, -192);
    ctx.bezierCurveTo(122, -192, 188, -110, 188, 0);
    ctx.bezierCurveTo(188, 140, 178, 262, 152, 346);
    ctx.lineTo(-152, 346);
    ctx.bezierCurveTo(-178, 262, -188, 140, -188, 0);
    ctx.bezierCurveTo(-188, -110, -122, -192, 0, -192);
    ctx.closePath();
    ctx.fill();
  } else if (c.hairStyle === 'scarf') {
    ctx.beginPath();
    ctx.moveTo(0, -206);
    ctx.bezierCurveTo(126, -206, 192, -120, 192, -10);
    ctx.bezierCurveTo(192, 100, 162, 182, 130, 226);
    ctx.quadraticCurveTo(0, 276, -130, 226);
    ctx.bezierCurveTo(-162, 182, -192, 100, -192, -10);
    ctx.bezierCurveTo(-192, -120, -126, -206, 0, -206);
    ctx.closePath();
    ctx.fill();
  }

  if (c.hairStyle !== 'scarf') {
    ctx.fillStyle = shade(c.skin, -0.1);
    ctx.beginPath();
    ctx.ellipse(-150, 6, 22, 34, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(150, 6, 22, 34, 0, 0, TAU);
    ctx.fill();
  }

  // Face
  ctx.fillStyle = c.skin;
  facePath(ctx, c.hairStyle === 'scarf' ? 0.9 : 1);
  ctx.fill();

  drawBlush(ctx, e);
  drawEyes(ctx, c, e, s);
  drawBrows(ctx, c, e);

  // Nose
  ctx.strokeStyle = shade(c.skin, -0.3);
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, 26);
  ctx.quadraticCurveTo(12, 46, -8, 52);
  ctx.stroke();

  drawMouth(ctx, c, e, s);

  // Hair or scarf in front of the face.
  if (c.hairStyle === 'long') {
    ctx.fillStyle = c.hair;
    ctx.beginPath();
    ctx.moveTo(-158, -20);
    ctx.bezierCurveTo(-172, -140, -92, -198, 0, -198);
    ctx.bezierCurveTo(92, -198, 172, -140, 158, -20);
    ctx.bezierCurveTo(150, -80, 120, -112, 60, -122);
    ctx.bezierCurveTo(0, -100, -70, -104, -118, -138);
    ctx.bezierCurveTo(-142, -112, -152, -70, -158, -20);
    ctx.closePath();
    ctx.fill();
  } else if (c.hairStyle === 'short') {
    ctx.fillStyle = c.hair;
    ctx.beginPath();
    ctx.moveTo(-156, -28);
    ctx.bezierCurveTo(-172, -150, -92, -204, 0, -204);
    ctx.bezierCurveTo(92, -204, 172, -150, 156, -28);
    ctx.bezierCurveTo(150, -96, 128, -132, 78, -140);
    ctx.bezierCurveTo(20, -150, -40, -150, -92, -136);
    ctx.bezierCurveTo(-132, -124, -150, -90, -156, -28);
    ctx.closePath();
    ctx.fill();
  } else if (c.hairStyle === 'scarf') {
    ctx.fillStyle = s.brand;
    ctx.beginPath();
    ctx.moveTo(-140, -36);
    ctx.bezierCurveTo(-124, -152, -62, -196, 0, -196);
    ctx.bezierCurveTo(62, -196, 124, -152, 140, -36);
    ctx.bezierCurveTo(112, -98, 62, -126, 0, -126);
    ctx.bezierCurveTo(-62, -126, -112, -98, -140, -36);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = shade(s.brand, -0.18);
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-136, -40);
    ctx.bezierCurveTo(-110, -98, -60, -124, 0, -124);
    ctx.bezierCurveTo(60, -124, 110, -98, 136, -40);
    ctx.stroke();
  }

  if (c.glasses) drawGlasses(ctx);
}

function drawCharacter(ctx, s, L) {
  const c = s.character;
  const e = s.emotion;
  const breath = Math.sin((s.t * TAU) / 4.2);
  const sway = Math.sin((s.t * TAU) / 5.6) * 1.6 * e.sway;
  const dance = s.musicOn ? s.dance : 0;
  const bob = (s.pulse || 0) * 14 * dance;
  const talk = s.openness || 0;

  ctx.save();
  ctx.translate(L.cx, L.cy + L.scale * (breath * 3 + bob * 0.5));
  ctx.scale(L.scale, L.scale);
  drawBust(ctx, c, s.brand, s.pulse || 0);

  ctx.save();
  ctx.translate(0, 200);
  ctx.rotate(((sway + (s.musicOn ? Math.sin((s.beats || 0) * Math.PI) * 3.5 * dance : 0)) * Math.PI) / 180);
  ctx.translate(0, -200 - breath * 2 + bob * 0.35 + talk * 3);
  ctx.scale(1, 1 + breath * 0.006);
  drawHead(ctx, c, e, s);
  ctx.restore();

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------

function wrapWords(ctx, words, maxWidth) {
  const space = ctx.measureText(' ').width;
  const lines = [];
  let line = { words: [], width: 0 };
  words.forEach((word, i) => {
    const w = ctx.measureText(word).width;
    const add = line.words.length ? space + w : w;
    if (line.words.length && line.width + add > maxWidth) {
      lines.push(line);
      line = { words: [], width: 0 };
    }
    line.width += line.words.length ? space + w : w;
    line.words.push({ i, w });
  });
  if (line.words.length) lines.push(line);
  return lines;
}

function drawCaption(ctx, s, L) {
  const cap = s.caption;
  if (!cap || !cap.words || cap.words.length === 0) return;
  const fs = (L.portrait ? 46 : 40) * L.fontScale;
  ctx.font = `700 ${fs}px ${FONT_STACK}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const lines = wrapWords(ctx, cap.words, L.textW);
  const active = clamp(cap.active, -1, cap.words.length - 1);
  let activeLine = 0;
  lines.forEach((line, li) => {
    if (line.words.some((w) => w.i === active)) activeLine = li;
  });
  const startLine = clamp(activeLine, 0, Math.max(0, lines.length - 2));
  const visible = lines.slice(startLine, startLine + 2);
  const lh = fs * 1.36;
  const space = ctx.measureText(' ').width;
  const boxW = Math.max(...visible.map((line) => line.width)) + 56 * L.fontScale;
  const boxH = visible.length * lh + 34 * L.fontScale;
  const bx = L.textX - boxW / 2;
  const by = L.capBottom - boxH;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
  roundRect(ctx, bx, by, boxW, boxH, 26 * L.fontScale);
  ctx.fill();
  visible.forEach((line, li) => {
    let x = L.textX - line.width / 2;
    const y = by + 17 * L.fontScale + lh * li + fs * 0.9;
    for (const { i, w } of line.words) {
      const isActive = i === active;
      ctx.fillStyle = isActive ? '#fde047' : i < active ? '#ffffff' : 'rgba(255, 255, 255, 0.7)';
      ctx.fillText(cap.words[i], x, y - (isActive ? 3 * L.fontScale : 0));
      x += w + space;
    }
  });
}

function drawTagline(ctx, s, L) {
  const tag = s.tagline;
  if (!tag || !tag.words || tag.words.length === 0) return;
  const fs = (L.portrait ? 84 : 70) * L.fontScale;
  ctx.font = `800 ${fs}px ${FONT_STACK}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const lines = wrapWords(ctx, tag.words, L.textW);
  const space = ctx.measureText(' ').width;
  const lh = fs * 1.22;
  lines.forEach((line, li) => {
    let x = L.textX - line.width / 2;
    const y = L.taglineY + lh * li + fs * 0.86;
    for (const { i, w } of line.words) {
      if (i < tag.visible) {
        const pop = i === tag.visible - 1 ? tag.pop : 0;
        const cx = x + w / 2;
        const cy = y - fs * 0.34;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1 + 0.22 * pop, 1 + 0.22 * pop);
        ctx.translate(-cx, -cy);
        ctx.strokeStyle = shade(s.brand, -0.3);
        ctx.lineWidth = fs * 0.2;
        ctx.strokeText(tag.words[i], x, y);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(tag.words[i], x, y);
        ctx.restore();
      }
      x += w + space;
    }
  });
}

function drawNameTag(ctx, s, L) {
  const label = [s.nameTag, s.role].filter(Boolean).join(' · ');
  if (!label) return;
  const fs = 34 * L.fontScale;
  ctx.font = `700 ${fs}px ${FONT_STACK}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const tw = ctx.measureText(label).width;
  const h = fs * 1.8;
  const w = tw + fs * 1.5;
  ctx.fillStyle = s.brand;
  roundRect(ctx, L.nameX, L.nameY, w, h, 16 * L.fontScale);
  ctx.fill();
  ctx.fillStyle = s.accent;
  roundRect(ctx, L.nameX, L.nameY, 10 * L.fontScale, h, 5 * L.fontScale);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, L.nameX + fs * 0.9, L.nameY + h * 0.68);
}

function drawLogo(ctx, s, L) {
  if (!s.logo) return;
  const size = L.logoSize;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  roundRect(ctx, L.logoX, L.logoY, size, size, 22 * L.fontScale);
  ctx.fill();
  const img = s.logo;
  const k = Math.min((size - 20) / img.width, (size - 20) / img.height);
  const dw = img.width * k;
  const dh = img.height * k;
  ctx.drawImage(img, L.logoX + (size - dw) / 2, L.logoY + (size - dh) / 2, dw, dh);
}

function drawLiveBadge(ctx, s, L) {
  if (!s.live) return;
  const fs = 30 * L.fontScale;
  ctx.font = `800 ${fs}px ${FONT_STACK}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const x = 40 * L.fontScale;
  const y = 44 * L.fontScale;
  const w = fs * 4.2;
  const h = fs * 1.7;
  ctx.fillStyle = '#dc2626';
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = Math.floor(s.t * 2) % 2 === 0 ? '#ffffff' : 'rgba(255, 255, 255, 0.35)';
  ctx.beginPath();
  ctx.arc(x + h * 0.5, y + h / 2, h * 0.17, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText('LIVE', x + h * 0.86, y + h * 0.7);
}

function drawEqualiser(ctx, s, L, W) {
  if (!s.eq || !s.musicOn) return;
  const bars = 18;
  const totalW = W * (L.portrait ? 0.56 : 0.3);
  const x0 = L.portrait ? (W - totalW) / 2 : L.textX - totalW / 2;
  const bw = totalW / bars;
  const maxH = 56 * L.fontScale;
  const count = s.eq.length;
  for (let i = 0; i < bars; i += 1) {
    const bin = Math.min(count - 1, Math.floor((i / bars) * count * 0.6));
    const v = s.eq[bin] / 255;
    const h = Math.max(6 * L.fontScale, v * maxH);
    ctx.fillStyle = i % 2 ? s.brand : shade(s.brand, -0.2);
    ctx.globalAlpha = 0.9;
    roundRect(ctx, x0 + i * bw + bw * 0.18, L.eqY - h, bw * 0.64, h, bw * 0.3);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function createScene(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 720;
  let H = 1280;
  let pixelScale = 1;

  function resize(width, height, scale = 1) {
    W = width;
    H = height;
    pixelScale = scale;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  }

  function draw(s) {
    const L = layoutFor(W, H);
    ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const state = { ...s, blink: blinkAt(s.t) };
    // When a remote human-video stream is attached, the canvas stays transparent
    // over the <video> element and only the overlays are drawn.
    if (!state.human) {
      drawBackdrop(ctx, W, H, state, L);
      drawTagline(ctx, state, L);
      drawCharacter(ctx, state, L);
    }
    drawEqualiser(ctx, state, L, W);
    drawNameTag(ctx, state, L);
    drawLogo(ctx, state, L);
    drawLiveBadge(ctx, state, L);
    drawCaption(ctx, state, L);
  }

  /** Small portrait of a character for the picker. */
  function thumbnail(character, emotion, brand, size = 132) {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = shade(brand, 0.84);
    g.fillRect(0, 0, size, size);
    drawCharacter(
      g,
      { t: 0.4, character, emotion, brand, openness: 0, pulse: 0, musicOn: false, dance: 0, beats: 0, blink: 0 },
      { cx: size / 2, cy: size * 0.47, scale: size / 520 },
    );
    return c;
  }

  return { draw, resize, thumbnail, get width() { return W; }, get height() { return H; } };
}
