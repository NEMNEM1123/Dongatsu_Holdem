/**
 * 화면에 쓰는 이미지를 캔버스로 그린다. 브라우저에서 실행하며, generate.mjs가 불러 파일로 저장한다.
 * 모든 그림은 여기서 직접 그린 것이라 외부 저작물이 없다. 난수는 시드를 고정해 항상 같은 그림이 나온다.
 */
let seed = 7;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
}

const TAU = Math.PI * 2;
const SERIF = "Georgia, 'Times New Roman', serif";

function linear(g, x0, y0, x1, y1, stops) {
  const grad = g.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([at, color]) => grad.addColorStop(at, color));
  return grad;
}

function radial(g, x, y, r0, r1, stops) {
  const grad = g.createRadialGradient(x, y, r0, x, y, r1);
  stops.forEach(([at, color]) => grad.addColorStop(at, color));
  return grad;
}

function rounded(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

const gold = (g, x0, y0, x1, y1) =>
  linear(g, x0, y0, x1, y1, [[0, "#8a6a2c"], [0.25, "#f6dc8f"], [0.5, "#b88e3d"], [0.75, "#fbe9ac"], [1, "#7d5d22"]]);

/** 픽셀 단위 잡티. 이미 그린 부분(불투명)에만 넣는다 */
function grain(g, w, h, amount) {
  const data = g.getImageData(0, 0, w, h);
  const d = data.data;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const n = (rnd() - 0.5) * amount;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  g.putImageData(data, 0, 0);
}

/** 짧은 섬유. 가장자리를 넘으면 반대쪽에도 그려 이어 붙일 수 있게 한다 */
function fibers(g, w, h, count, colors) {
  g.lineWidth = 1;
  for (let i = 0; i < count; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const a = rnd() * TAU;
    const len = 2 + rnd() * 5;
    g.strokeStyle = colors[(rnd() * colors.length) | 0];
    for (const dx of [-w, 0, w]) {
      for (const dy of [-h, 0, h]) {
        if (x + dx < -8 || x + dx > w + 8 || y + dy < -8 || y + dy > h + 8) continue;
        g.beginPath();
        g.moveTo(x + dx, y + dy);
        g.lineTo(x + dx + Math.cos(a) * len, y + dy + Math.sin(a) * len);
        g.stroke();
      }
    }
  }
}

// ───────── 재질 ─────────

function felt() {
  const [c, g] = canvas(384, 384);
  g.fillStyle = "#14543b";
  g.fillRect(0, 0, 384, 384);
  fibers(g, 384, 384, 5200, ["rgba(190,255,220,0.07)", "rgba(0,20,10,0.16)", "rgba(110,190,150,0.09)"]);
  grain(g, 384, 384, 17);
  return c;
}

/** 가로로 이어지는 나뭇결. 물결의 주기를 폭의 정수배로 두어 이음새가 없다 */
function paintWood(g, w, h) {
  g.fillStyle = "#4a2716";
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 260; i++) {
    const y = rnd() * h;
    const amp = 2 + rnd() * 9;
    const k = 1 + ((rnd() * 3) | 0);
    const phase = rnd() * TAU;
    const dark = rnd() < 0.6;
    g.strokeStyle = dark ? `rgba(20,8,2,${0.1 + rnd() * 0.3})` : `rgba(214,140,80,${0.05 + rnd() * 0.18})`;
    g.lineWidth = 0.6 + rnd() * 3.4;
    for (const dy of [-h, 0, h]) {
      g.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const t = (x / w) * TAU;
        const yy = y + dy + Math.sin(t * k + phase) * amp + Math.sin(t * (k + 3) + phase * 2) * amp * 0.3;
        if (x) g.lineTo(x, yy);
        else g.moveTo(x, yy);
      }
      g.stroke();
    }
  }
}

function wood() {
  const [c, g] = canvas(512, 512);
  paintWood(g, 512, 512);
  grain(g, 512, 512, 12);
  return c;
}

function background() {
  const W = 1600;
  const H = 1200;
  const [c, g] = canvas(W, H);
  g.fillStyle = "#0b0d11";
  g.fillRect(0, 0, W, H);
  // 은은한 마름모 무늬
  g.strokeStyle = "rgba(214,175,100,0.045)";
  g.lineWidth = 1;
  for (let x = -H; x < W + H; x += 56) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + H, H);
    g.moveTo(x, H);
    g.lineTo(x + H, 0);
    g.stroke();
  }
  g.fillStyle = radial(g, W / 2, -120, 0, 1050, [[0, "rgba(38,112,84,0.42)"], [0.55, "rgba(20,60,50,0.16)"], [1, "rgba(0,0,0,0)"]]);
  g.fillRect(0, 0, W, H);
  g.fillStyle = radial(g, W / 2, H / 2, 300, 1100, [[0, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,0.68)"]]);
  g.fillRect(0, 0, W, H);
  grain(g, W, H, 7);
  return c;
}

// ───────── 홀덤 테이블 ─────────

/** 위에서 본 테이블: 그림자 → 가죽 팔걸이 → 원목 → 금테 → 펠트 */
function table(W, H, radius) {
  const [c, g] = canvas(W, H);
  const u = Math.min(W, H) / 100;
  const ring = (inset) => rounded(g, inset, inset, W - inset * 2, H - inset * 2, Math.max(8, radius - inset));

  g.save();
  g.shadowColor = "rgba(0,0,0,0.75)";
  g.shadowBlur = u * 3.5;
  g.shadowOffsetY = u * 1.6;
  ring(u * 4);
  g.fillStyle = "#160e09";
  g.fill();
  g.restore();

  // 가죽 팔걸이: 여러 겹의 선으로 둥근 단면을 만든다
  const leather = ["#0f0a07", "#1c120c", "#2b1b12", "#3a2518", "#472e1e", "#3a2518", "#241710"];
  leather.forEach((color, i) => {
    ring(u * (4 + i * 0.75));
    g.fillStyle = color;
    g.fill();
  });
  g.save();
  g.setLineDash([u * 0.9, u * 0.7]);
  g.strokeStyle = "rgba(232,196,140,0.38)";
  g.lineWidth = u * 0.18;
  ring(u * 8.7);
  g.stroke();
  g.restore();

  // 원목 띠
  const [plank, pg] = canvas(W, H);
  paintWood(pg, W, H);
  g.save();
  ring(u * 9.4);
  g.clip();
  g.drawImage(plank, 0, 0);
  g.fillStyle = linear(g, 0, 0, 0, H, [[0, "rgba(255,214,170,0.20)"], [0.4, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,0.42)"]]);
  g.fillRect(0, 0, W, H);
  g.restore();

  ring(u * 12.6);
  g.fillStyle = gold(g, 0, 0, W, H);
  g.fill();
  ring(u * 13.3);
  g.fillStyle = "#07130e";
  g.fill();

  // 펠트
  const [cloth, cg] = canvas(W, H);
  cg.fillStyle = "#125038";
  cg.fillRect(0, 0, W, H);
  fibers(cg, W, H, (W * H) / 75, ["rgba(190,255,220,0.06)", "rgba(0,20,10,0.14)", "rgba(110,190,150,0.08)"]);
  grain(cg, W, H, 14);
  g.save();
  ring(u * 13.8);
  g.clip();
  g.drawImage(cloth, 0, 0);
  g.translate(W / 2, H / 2);
  g.scale(W / H, 1);
  g.fillStyle = radial(g, 0, -H * 0.04, 0, H * 0.56, [[0, "rgba(140,255,200,0.17)"], [0.55, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,0.55)"]]);
  g.fillRect(-H / 2, -H / 2, H, H);
  g.restore();
  g.save();
  ring(u * 13.8);
  g.clip();
  g.shadowColor = "rgba(0,0,0,0.8)";
  g.shadowBlur = u * 3;
  ring(u * 12.9);
  g.strokeStyle = "#000";
  g.lineWidth = u * 1.8;
  g.stroke();
  g.restore();

  // 베팅 라인과 가운데 글자 (공개 카드가 놓이는 자리 아래)
  ring(u * 21);
  g.strokeStyle = "rgba(232,205,140,0.34)";
  g.lineWidth = u * 0.28;
  g.stroke();
  g.textAlign = "center";
  g.fillStyle = "rgba(235,210,150,0.17)";
  const size = Math.min(W * 0.05, H * 0.085);
  g.font = `700 ${size}px ${SERIF}`;
  g.fillText("DONGATSU", W / 2, H * 0.68);
  g.font = `400 ${size * 0.46}px ${SERIF}`;
  g.fillText("· TEXAS HOLD'EM ·", W / 2, H * 0.68 + size * 0.72);
  return c;
}

// ───────── 카드·칩 ─────────

function suitPath(g, suit, x, y, s) {
  g.beginPath();
  const circle = (cx, cy, r) => {
    g.moveTo(cx + r, cy);
    g.arc(cx, cy, r, 0, TAU);
  };
  if (suit === "h" || suit === "s") {
    const f = suit === "h" ? 1 : -1;
    const oy = suit === "h" ? y : y - s * 0.12;
    g.moveTo(x, oy + f * s * 0.5);
    g.bezierCurveTo(x - s * 0.75, oy + f * s * 0.02, x - s * 0.5, oy - f * s * 0.52, x, oy - f * s * 0.18);
    g.bezierCurveTo(x + s * 0.5, oy - f * s * 0.52, x + s * 0.75, oy + f * s * 0.02, x, oy + f * s * 0.5);
  } else if (suit === "d") {
    g.moveTo(x, y - s * 0.52);
    g.quadraticCurveTo(x + s * 0.14, y - s * 0.2, x + s * 0.4, y);
    g.quadraticCurveTo(x + s * 0.14, y + s * 0.2, x, y + s * 0.52);
    g.quadraticCurveTo(x - s * 0.14, y + s * 0.2, x - s * 0.4, y);
    g.quadraticCurveTo(x - s * 0.14, y - s * 0.2, x, y - s * 0.52);
  } else {
    circle(x, y - s * 0.24, s * 0.23);
    circle(x - s * 0.25, y + s * 0.09, s * 0.23);
    circle(x + s * 0.25, y + s * 0.09, s * 0.23);
  }
  if (suit === "s" || suit === "c") {
    g.moveTo(x, y);
    g.quadraticCurveTo(x - s * 0.02, y + s * 0.36, x - s * 0.2, y + s * 0.5);
    g.lineTo(x + s * 0.2, y + s * 0.5);
    g.quadraticCurveTo(x + s * 0.02, y + s * 0.36, x, y);
  }
  g.fill("nonzero");
}

const SUIT_COLOR = { s: "#15171c", c: "#15171c", h: "#c1202f", d: "#c1202f" };

function star(g, x, y, r, points = 5) {
  g.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const rr = i % 2 ? r * 0.45 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fill();
}

/** 광대 모자와 가면 */
function jester(g, x, y, s, colors) {
  const horn = (dx, tipX, tipY, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(x + dx - s * 0.17, y);
    g.quadraticCurveTo(x + dx - s * 0.05, y - s * 0.36, x + tipX, y + tipY);
    g.quadraticCurveTo(x + dx + s * 0.18, y - s * 0.24, x + dx + s * 0.17, y);
    g.fill();
    g.fillStyle = gold(g, x + tipX - 8, y + tipY - 8, x + tipX + 8, y + tipY + 8);
    g.beginPath();
    g.arc(x + tipX, y + tipY, s * 0.075, 0, TAU);
    g.fill();
  };
  horn(-s * 0.18, -s * 0.55, -s * 0.12, colors[0]);
  horn(s * 0.18, s * 0.55, -s * 0.12, colors[1]);
  horn(0, s * 0.03, -s * 0.52, colors[2]);
  g.fillStyle = gold(g, x - s / 2, y, x + s / 2, y);
  rounded(g, x - s * 0.38, y - s * 0.03, s * 0.76, s * 0.11, s * 0.05);
  g.fill();
  g.fillStyle = "#f7ead4";
  g.beginPath();
  g.ellipse(x, y + s * 0.3, s * 0.27, s * 0.25, 0, 0, TAU);
  g.fill();
  g.strokeStyle = "#24170f";
  g.lineWidth = s * 0.035;
  g.lineCap = "round";
  for (const side of [-1, 1]) {
    g.beginPath();
    g.arc(x + side * s * 0.11, y + s * 0.27, s * 0.055, Math.PI * 1.1, Math.PI * 1.9);
    g.stroke();
  }
  g.beginPath();
  g.arc(x, y + s * 0.33, s * 0.13, Math.PI * 0.18, Math.PI * 0.82);
  g.stroke();
}

/** (x, y)가 가운데인 앞면 카드 */
function face(g, x, y, w, angle, rank, suit) {
  const h = w * 1.4;
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.shadowColor = "rgba(0,0,0,0.55)";
  g.shadowBlur = w * 0.1;
  g.shadowOffsetY = w * 0.05;
  rounded(g, -w / 2, -h / 2, w, h, w * 0.075);
  g.fillStyle = linear(g, -w / 2, -h / 2, w / 2, h / 2, [[0, "#ffffff"], [1, "#e9e6dc"]]);
  g.fill();
  g.shadowColor = "transparent";
  if (rank === "JOKER") {
    jester(g, 0, -h * 0.03, w * 0.62, ["#b3263a", "#1f5fae", "#1c7d4a"]);
    g.fillStyle = "#2a1c12";
    g.font = `700 ${w * 0.15}px ${SERIF}`;
    g.textAlign = "center";
    g.fillText("JOKER", 0, h * 0.37);
  } else {
    g.fillStyle = SUIT_COLOR[suit];
    g.textAlign = "center";
    g.font = `700 ${w * 0.25}px ${SERIF}`;
    g.fillText(rank, -w * 0.31, -h * 0.5 + w * 0.29);
    suitPath(g, suit, -w * 0.31, -h * 0.5 + w * 0.44, w * 0.17);
    suitPath(g, suit, w * 0.04, h * 0.08, w * 0.56);
  }
  g.restore();
}

function paintBack(g, w, h) {
  rounded(g, 0, 0, w, h, w * 0.075);
  g.fillStyle = "#f4f1e8";
  g.fill();
  const m = w * 0.055;
  rounded(g, m, m, w - m * 2, h - m * 2, w * 0.05);
  g.fillStyle = radial(g, w / 2, h / 2, 0, h * 0.62, [[0, "#9d2335"], [1, "#4c0d1a"]]);
  g.fill();
  g.save();
  g.clip();
  g.strokeStyle = "rgba(246,214,138,0.34)";
  g.lineWidth = w * 0.006;
  const step = w * 0.1;
  for (let x = -h; x < w + h; x += step) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + h, h);
    g.moveTo(x + h, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  g.fillStyle = "rgba(246,214,138,0.55)";
  for (let y = 0; y < h; y += step) for (let x = (y / step) % 2 ? 0 : step / 2; x < w + step; x += step) star(g, x, y, w * 0.012, 4);
  g.restore();
  for (const inset of [w * 0.095, w * 0.12]) {
    rounded(g, inset, inset, w - inset * 2, h - inset * 2, w * 0.035);
    g.strokeStyle = gold(g, 0, 0, w, h);
    g.lineWidth = w * 0.011;
    g.stroke();
  }
  g.beginPath();
  g.arc(w / 2, h / 2, w * 0.21, 0, TAU);
  g.fillStyle = "#4c0d1a";
  g.fill();
  g.lineWidth = w * 0.025;
  g.strokeStyle = gold(g, w * 0.3, h * 0.4, w * 0.7, h * 0.6);
  g.stroke();
  g.fillStyle = gold(g, w * 0.35, h * 0.4, w * 0.65, h * 0.6);
  star(g, w / 2, h / 2, w * 0.14, 8);
}

function cardBackImage() {
  const [c, g] = canvas(300, 420);
  paintBack(g, 300, 420);
  return c;
}

function backCard(g, x, y, w, angle) {
  const [c, cg] = canvas(300, 420);
  paintBack(cg, 300, 420);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.shadowColor = "rgba(0,0,0,0.55)";
  g.shadowBlur = w * 0.1;
  g.shadowOffsetY = w * 0.05;
  g.drawImage(c, -w / 2, -w * 0.7, w, w * 1.4);
  g.restore();
}

function jokerImage(color) {
  const [c, g] = canvas(300, 420);
  rounded(g, 0, 0, 300, 420, 22);
  g.fillStyle = color ? linear(g, 0, 0, 300, 420, [[0, "#fff6d8"], [1, "#f2c9de"]]) : linear(g, 0, 0, 300, 420, [[0, "#ffffff"], [1, "#d9d9de"]]);
  g.fill();
  g.strokeStyle = color ? "#b4237a" : "#23252b";
  g.lineWidth = 6;
  rounded(g, 14, 14, 272, 392, 16);
  g.stroke();
  jester(g, 150, 185, 215, color ? ["#d02a52", "#2267c4", "#1f9456"] : ["#2b2e36", "#5a5f6b", "#16181d"]);
  g.fillStyle = color ? "#8e1c60" : "#16181d";
  g.textAlign = "center";
  g.font = `700 52px ${SERIF}`;
  g.fillText("JOKER", 150, 372);
  for (const [x, y] of [[48, 56], [252, 56]]) star(g, x, y, 20);
  return c;
}

/** (x, y)가 가운데인 위에서 본 칩 */
function paintChip(g, x, y, r, base, stripe = "#f6efe0") {
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.fillStyle = base;
  g.fill();
  g.fillStyle = stripe;
  for (let i = 0; i < 6; i++) {
    g.beginPath();
    g.arc(0, 0, r, (i * TAU) / 6, (i * TAU) / 6 + 0.42);
    g.arc(0, 0, r * 0.74, (i * TAU) / 6 + 0.42, i * (TAU / 6), true);
    g.fill();
  }
  g.beginPath();
  g.arc(0, 0, r * 0.68, 0, TAU);
  g.fillStyle = base;
  g.fill();
  g.setLineDash([r * 0.09, r * 0.07]);
  g.strokeStyle = stripe;
  g.lineWidth = r * 0.045;
  g.beginPath();
  g.arc(0, 0, r * 0.57, 0, TAU);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = radial(g, -r * 0.35, -r * 0.45, 0, r * 1.5, [[0, "rgba(255,255,255,0.35)"], [0.45, "rgba(255,255,255,0)"], [1, "rgba(0,0,0,0.38)"]]);
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.fill();
  g.restore();
}

function chipImage() {
  const [c, g] = canvas(256, 256);
  paintChip(g, 128, 128, 124, "#d97a1e");
  g.fillStyle = "#fff3df";
  star(g, 128, 128, 48);
  return c;
}

/** 비스듬히 본 칩 더미 */
function stack(g, x, y, r, count, color) {
  for (let i = 0; i < count; i++) {
    const cy = y - i * r * 0.2;
    g.save();
    if (!i) {
      g.shadowColor = "rgba(0,0,0,0.6)";
      g.shadowBlur = r * 0.5;
    }
    g.beginPath();
    g.ellipse(x, cy, r, r * 0.42, 0, 0, TAU);
    g.fillStyle = "#101010";
    g.fill();
    g.restore();
    g.save();
    g.translate(x, cy - r * 0.1);
    g.scale(1, 0.42);
    const jitter = rnd() * 1.2;
    g.rotate(jitter);
    paintChip(g, 0, 0, r, color);
    g.restore();
  }
}

// ───────── 게임 표지 ─────────

function scene(paint, glow = "rgba(140,255,200,0.22)") {
  const W = 960;
  const H = 540;
  const [c, g] = canvas(W, H);
  const [cloth] = [felt()];
  g.fillStyle = g.createPattern(cloth, "repeat");
  g.fillRect(0, 0, W, H);
  g.fillStyle = radial(g, W * 0.5, H * 0.34, 0, W * 0.68, [[0, glow], [0.5, "rgba(0,0,0,0.12)"], [1, "rgba(0,0,0,0.78)"]]);
  g.fillRect(0, 0, W, H);
  paint(g, W, H);
  g.fillStyle = linear(g, 0, H * 0.55, 0, H, [[0, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,0.62)"]]);
  g.fillRect(0, 0, W, H);
  return c;
}

const coverHoldem = () =>
  scene((g, W) => {
    [["10", "h"], ["J", "h"], ["Q", "h"]].forEach(([r, s], i) => face(g, 560 + i * 112, 142, 98, (i - 1) * 0.05, r, s));
    face(g, 258, 296, 186, -0.2, "A", "s");
    face(g, 392, 284, 186, 0.13, "K", "s");
    stack(g, 614, 420, 66, 9, "#b3263a");
    stack(g, 752, 438, 66, 6, "#1c1f27");
    stack(g, 700, 492, 66, 3, "#d97a1e");
    stack(g, W - 90, 392, 50, 7, "#1f6f4a");
  });

const coverBlackjack = () =>
  scene((g, W) => {
    g.strokeStyle = "rgba(246,214,138,0.5)";
    g.lineWidth = 3;
    for (const r of [470, 520]) {
      g.beginPath();
      g.arc(W / 2, -180, r, Math.PI * 0.2, Math.PI * 0.8);
      g.stroke();
    }
    backCard(g, 668, 182, 140, 0.12);
    face(g, 556, 174, 140, -0.05, "6", "d");
    face(g, 374, 308, 196, -0.15, "A", "s");
    face(g, 522, 316, 196, 0.12, "K", "h");
    stack(g, 168, 440, 70, 7, "#1c1f27");
    stack(g, 780, 446, 70, 5, "#d97a1e");
    paintChip(g, 872, 356, 46, "#b3263a");
  });

const coverOnecard = () =>
  scene((g) => {
    const hand = [["2", "c"], ["7", "d"], ["J", "s"], ["Q", "h"], ["A", "s"], ["JOKER", ""]];
    hand.forEach(([r, s], i) => {
      const a = (i - 2.5) * 0.19;
      face(g, 480 + Math.sin(a) * 440, 730 - Math.cos(a) * 440, 168, a, r, s);
    });
    backCard(g, 122, 168, 112, -0.35);
    backCard(g, 840, 168, 112, 0.35);
  }, "rgba(255,190,120,0.24)");

function paintStain(g, x, y, r) {
  g.save();
  g.translate(x, y);
  const blob = (scale, color) => {
    g.fillStyle = color;
    g.beginPath();
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * TAU;
      const rr = r * scale * (0.86 + 0.1 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 7));
      g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * 0.82);
    }
    g.fill();
  };
  blob(1, "rgba(86,46,14,0.92)");
  blob(0.82, "rgba(150,96,40,0.9)");
  blob(0.56, "rgba(180,122,58,0.75)");
  g.fillStyle = "rgba(86,46,14,0.85)";
  for (let i = 0; i < 9; i++) {
    const a = rnd() * TAU;
    g.beginPath();
    g.arc(Math.cos(a) * r * (1 + rnd() * 0.18), Math.sin(a) * r * 0.8 * (1 + rnd() * 0.18), r * (0.03 + rnd() * 0.07), 0, TAU);
    g.fill();
  }
  g.fillStyle = "rgba(255,236,200,0.28)";
  g.beginPath();
  g.ellipse(-r * 0.3, -r * 0.3, r * 0.25, r * 0.09, -0.6, 0, TAU);
  g.fill();
  g.restore();
}

function stainImage() {
  const [c, g] = canvas(160, 140);
  paintStain(g, 80, 70, 64);
  return c;
}

const coverJob = () =>
  scene((g) => {
    paintStain(g, 220, 330, 92);
    paintStain(g, 372, 168, 52);
    paintStain(g, 790, 392, 66);
    // 지나간 자리의 광택
    g.strokeStyle = "rgba(220,255,240,0.17)";
    g.lineWidth = 74;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(330, 400);
    g.bezierCurveTo(480, 250, 520, 420, 610, 300);
    g.stroke();
    // 스펀지
    g.save();
    g.translate(630, 270);
    g.rotate(-0.32);
    g.shadowColor = "rgba(0,0,0,0.6)";
    g.shadowBlur = 28;
    g.shadowOffsetY = 18;
    rounded(g, -140, -52, 280, 140, 30);
    g.fillStyle = linear(g, 0, -50, 0, 90, [[0, "#ffd54a"], [1, "#d99a12"]]);
    g.fill();
    g.shadowColor = "transparent";
    rounded(g, -140, -82, 280, 58, 22);
    g.fillStyle = linear(g, 0, -80, 0, -24, [[0, "#3fae6a"], [1, "#1f6f40"]]);
    g.fill();
    g.fillStyle = "rgba(150,98,0,0.34)";
    for (let i = 0; i < 46; i++) {
      g.beginPath();
      g.ellipse(-122 + rnd() * 244, -8 + rnd() * 80, 3 + rnd() * 8, 2 + rnd() * 5, rnd() * 3, 0, TAU);
      g.fill();
    }
    g.restore();
    for (let i = 0; i < 34; i++) {
      const x = 430 + rnd() * 400;
      const y = 150 + rnd() * 280;
      const r = 5 + rnd() * 22;
      g.beginPath();
      g.arc(x, y, r, 0, TAU);
      g.fillStyle = radial(g, x - r * 0.35, y - r * 0.35, 0, r, [[0, "rgba(255,255,255,0.85)"], [0.3, "rgba(230,248,255,0.24)"], [1, "rgba(200,235,255,0.4)"]]);
      g.fill();
    }
  });

// ───────── 메뉴 아이콘: 칩 위의 흰 그림 ─────────

function icon(color, paint) {
  const [c, g] = canvas(192, 192);
  paintChip(g, 96, 96, 94, color);
  g.fillStyle = g.strokeStyle = "#fff6e6";
  g.lineWidth = 8;
  g.lineCap = g.lineJoin = "round";
  paint(g);
  return c;
}

const iconAi = () =>
  icon("#2a5f9e", (g) => {
    rounded(g, 62, 74, 68, 52, 14);
    g.stroke();
    for (const x of [82, 110]) {
      g.beginPath();
      g.arc(x, 96, 7, 0, TAU);
      g.fill();
    }
    g.beginPath();
    g.moveTo(96, 74);
    g.lineTo(96, 58);
    g.moveTo(82, 113);
    g.lineTo(110, 113);
    g.stroke();
    g.beginPath();
    g.arc(96, 55, 6, 0, TAU);
    g.fill();
  });

const iconList = () =>
  icon("#1f7a52", (g) => {
    for (const y of [72, 96, 120]) {
      g.beginPath();
      g.arc(68, y, 5, 0, TAU);
      g.fill();
      g.beginPath();
      g.moveTo(85, y);
      g.lineTo(128, y);
      g.stroke();
    }
  });

const iconCreate = () =>
  icon("#a52b3c", (g) => {
    g.lineWidth = 14;
    g.beginPath();
    g.moveTo(96, 66);
    g.lineTo(96, 126);
    g.moveTo(66, 96);
    g.lineTo(126, 96);
    g.stroke();
  });

const iconSolo = () =>
  icon("#6a3b96", (g) => {
    g.beginPath();
    g.arc(96, 78, 17, 0, TAU);
    g.fill();
    g.beginPath();
    g.arc(96, 138, 34, Math.PI, 0);
    g.fill();
  });

const iconLearn = () =>
  icon("#a8641c", (g) => {
    g.beginPath();
    g.moveTo(96, 76);
    g.quadraticCurveTo(80, 64, 60, 70);
    g.lineTo(60, 120);
    g.quadraticCurveTo(80, 114, 96, 126);
    g.quadraticCurveTo(112, 114, 132, 120);
    g.lineTo(132, 70);
    g.quadraticCurveTo(112, 64, 96, 76);
    g.lineTo(96, 126);
    g.stroke();
  });

/** [파일 이름, 그리는 함수, webp 품질] */
window.ART = [
  ["bg", background, 0.82],
  ["felt", felt, 0.82],
  ["wood", wood, 0.84],
  ["table-wide", () => table(1600, 900, 450), 0.86],
  ["table-tall", () => table(900, 1500, 400), 0.86],
  ["card-back", cardBackImage, 0.9],
  ["joker-black", () => jokerImage(false), 0.9],
  ["joker-color", () => jokerImage(true), 0.9],
  ["chip", chipImage, 0.92],
  ["stain", stainImage, 0.9],
  ["cover-holdem", coverHoldem, 0.86],
  ["cover-blackjack", coverBlackjack, 0.86],
  ["cover-onecard", coverOnecard, 0.86],
  ["cover-job", coverJob, 0.86],
  ["icon-ai", iconAi, 0.92],
  ["icon-list", iconList, 0.92],
  ["icon-create", iconCreate, 0.92],
  ["icon-solo", iconSolo, 0.92],
  ["icon-learn", iconLearn, 0.92],
];
window.renderArt = (name) => {
  const [, paint, quality] = window.ART.find(([n]) => n === name);
  seed = 7 + name.length * 131;
  return paint().toDataURL("image/webp", quality);
};
