"use client";

/* Investure sticker pack with effects. Each sticker is a still WebP; its effect
 * (body motion, light sweeps, rays and particles) is drawn here with the Web
 * Animations API, so nothing extra is stored or downloaded. An effect plays once
 * when a sticker arrives while the chat is open, and again on every tap. Phones
 * set to "reduce motion" get the still pictures only. */

import { useEffect, useRef } from "react";

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
// Effect layer = the 132px sticker plus 30px on every side; this is its centre.
const CX = 96;
const CY = 96;

// Stickers sent after this page opened count as "new" and play once on arrival.
const OPENED_AT = Date.now();
const played = new Set<string>();

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function part(fx: HTMLElement, text: string, style: Partial<CSSStyleDeclaration>, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  const s = document.createElement("span");
  Object.assign(s.style, { position: "absolute", left: "0", top: "0", pointerEvents: "none", willChange: "transform, opacity" }, style);
  s.textContent = text;
  fx.appendChild(s);
  const an = s.animate(frames, { fill: "both", ...opts });
  an.onfinish = () => s.remove();
  an.oncancel = () => s.remove();
}

/** A light band sweeping across the sticker only (masked by the picture itself). */
function shine(box: HTMLElement, img: HTMLImageElement, { delay = 200, duration = 800, color = "rgba(255,255,255,.75)" } = {}) {
  const s = document.createElement("span");
  const url = `url("${img.currentSrc || img.src}")`;
  Object.assign(s.style, {
    position: "absolute", inset: "0", pointerEvents: "none", zIndex: "2",
    background: `linear-gradient(115deg,transparent 40%,${color} 50%,transparent 60%)`, backgroundSize: "300% 100%",
    maskImage: url, maskSize: "contain", maskRepeat: "no-repeat", maskPosition: "center", mixBlendMode: "screen",
  } as Partial<CSSStyleDeclaration>);
  s.style.setProperty("-webkit-mask-image", url);
  s.style.setProperty("-webkit-mask-size", "contain");
  s.style.setProperty("-webkit-mask-repeat", "no-repeat");
  s.style.setProperty("-webkit-mask-position", "center");
  box.appendChild(s);
  const an = s.animate([{ backgroundPosition: "100% 0" }, { backgroundPosition: "0% 0" }], { duration, delay, easing: "ease-in-out", fill: "both" });
  an.onfinish = () => s.remove();
  an.oncancel = () => s.remove();
}

/** Soft light rays turning behind the sticker. */
function rays(box: HTMLElement, color: string, duration = 1500) {
  const s = document.createElement("span");
  const mask = "radial-gradient(circle, #000 20%, transparent 70%)";
  Object.assign(s.style, {
    position: "absolute", left: "50%", top: "50%", width: "190px", height: "190px", marginLeft: "-95px", marginTop: "-95px",
    borderRadius: "50%", pointerEvents: "none", zIndex: "0",
    background: `repeating-conic-gradient(${color} 0deg 10deg, transparent 10deg 30deg)`, maskImage: mask,
  } as Partial<CSSStyleDeclaration>);
  s.style.setProperty("-webkit-mask-image", mask);
  box.insertBefore(s, box.firstChild);
  const an = s.animate(
    [{ transform: "rotate(0) scale(.4)", opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: "rotate(70deg) scale(1)", opacity: 0.9, offset: 0.7 }, { transform: "rotate(100deg) scale(1.1)", opacity: 0 }],
    { duration, easing: "ease-out", fill: "both" },
  );
  an.onfinish = () => s.remove();
  an.oncancel = () => s.remove();
}

function sparkles(fx: HTMLElement, n: number, colors: string[], { r1 = 50, r2 = 80, delay = 0 } = {}) {
  for (let i = 0; i < n; i++) {
    const a = rnd(0, 6.28), r = rnd(r1, r2), c = colors[i % colors.length];
    const at = `translate(${CX + Math.cos(a) * r}px,${CY + Math.sin(a) * r}px)`;
    part(fx, "✦", { color: c, fontSize: `${rnd(10, 18)}px`, textShadow: `0 0 8px ${c}` },
      [{ transform: `${at} scale(0) rotate(0)`, opacity: 0 }, { transform: `${at} scale(1.2) rotate(90deg)`, opacity: 1, offset: 0.45 }, { transform: `${at} scale(0) rotate(180deg)`, opacity: 0 }],
      { duration: rnd(700, 1000), delay: delay + rnd(0, 600), easing: "ease-in-out" });
  }
}

function coins(fx: HTMLElement, n: number, { fromY = CY, spread = 70, delay = 0 } = {}) {
  for (let i = 0; i < n; i++) {
    const d = rnd(12, 18), dx = rnd(-spread, spread), up = rnd(60, 100);
    part(fx, "₱", {
      width: `${d}px`, height: `${d}px`, borderRadius: "50%", display: "grid", placeItems: "center", lineHeight: "1",
      background: "radial-gradient(circle at 35% 30%,#FFF1A8,#F5C66B 55%,#C98B1E)", color: "#8a5d0c", fontSize: `${d * 0.6}px`, fontWeight: "800", boxShadow: "0 1px 3px rgba(0,0,0,.45)",
    },
      [{ transform: `translate(${CX}px,${fromY}px) scale(.4) rotateY(0)`, opacity: 0 },
        { transform: `translate(${CX + dx * 0.6}px,${fromY - up}px) scale(1) rotateY(360deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${CX + dx}px,${fromY + 70}px) scale(.9) rotateY(720deg)`, opacity: 0 }],
      { duration: rnd(1000, 1300), delay: delay + rnd(0, 300), easing: "cubic-bezier(.2,.6,.5,1)" });
  }
}

function ring(fx: HTMLElement, size: number, color: string, grow: number, duration: number, delay: number, width = 2) {
  const h = size / 2;
  part(fx, "", { width: `${size}px`, height: `${size}px`, borderRadius: "50%", border: `${width}px solid ${color}`, boxShadow: `0 0 12px ${color}` },
    [{ transform: `translate(${CX - h}px,${CY - h}px) scale(.55)`, opacity: 0.9 }, { transform: `translate(${CX - h}px,${CY - h}px) scale(${grow})`, opacity: 0 }],
    { duration, delay, easing: "ease-out" });
}

const glow = (c: string, px = 16) => `drop-shadow(0 0 ${px}px ${c})`;
const NONE = "drop-shadow(0 0 0 rgba(0,0,0,0))";

type Fx = (img: HTMLImageElement, fx: HTMLElement, box: HTMLElement) => void;

const FX: Record<string, Fx> = {
  coin(img, fx, box) {
    img.animate([
      { transform: "perspective(500px) rotateY(0) translateY(0)", filter: NONE },
      { transform: "perspective(500px) rotateY(360deg) translateY(-22px)", filter: glow("rgba(245,198,107,.9)"), offset: 0.5 },
      { transform: "perspective(500px) rotateY(720deg) translateY(0)", filter: NONE }], { duration: 1100, easing: "ease-in-out" });
    shine(box, img, { delay: 1000, duration: 700 });
    sparkles(fx, 8, ["#FFE9A8", "#F5C66B", "#fff"], { delay: 500 });
  },
  rocket(img, fx) {
    const rumble: Keyframe[] = [];
    for (let i = 0; i < 8; i++) rumble.push({ transform: `translate(${i % 2 ? 2 : -2}px,${i % 2 ? -1 : 1}px)`, offset: i * 0.035 });
    img.animate([...rumble,
      { transform: "translate(0,0) scale(1)", opacity: 1, offset: 0.3 },
      { transform: "translate(90px,-110px) scale(.55)", opacity: 0, offset: 0.55 },
      { transform: "translate(-80px,90px) scale(.55)", opacity: 0, offset: 0.56 },
      { transform: "translate(6px,-6px) scale(1.04)", opacity: 1, offset: 0.85 },
      { transform: "translate(0,0) scale(1)", opacity: 1 }], { duration: 1700, easing: "ease-in-out" });
    for (let i = 0; i < 22; i++) {
      const hot = i % 3 !== 0, d = hot ? rnd(6, 11) : rnd(12, 20);
      part(fx, "", {
        width: `${d}px`, height: `${d}px`, borderRadius: "50%",
        background: hot ? "radial-gradient(circle,#fff,#7FD4FF 45%,#FF9A3C 80%,transparent)" : "rgba(220,228,255,.55)", filter: hot ? "none" : "blur(3px)",
      },
        [{ transform: "translate(62px,132px) scale(.6)", opacity: 0 }, { opacity: 1, offset: 0.15 },
          { transform: `translate(${62 - rnd(20, 55)}px,${132 + rnd(20, 50)}px) scale(${hot ? 0.2 : 1.6})`, opacity: 0 }],
        { duration: rnd(450, 800), delay: rnd(0, 900), easing: "ease-out" });
    }
  },
  vault(img, fx, box) {
    img.animate([0, -5, 5, -4, 3, -1, 0].map((d, i) => ({ transform: `rotate(${d}deg) scale(${i === 3 ? 1.06 : 1})`, filter: i === 3 ? glow("rgba(245,198,107,.8)", 18) : NONE })), { duration: 900, easing: "ease-in-out" });
    rays(box, "rgba(255,214,120,.55)", 1600);
    coins(fx, 9, { fromY: 90, delay: 350 });
  },
  chart(img, fx) {
    img.animate([
      { transform: "scale(1,.25)", transformOrigin: "50% 92%", opacity: 0.4 },
      { transform: "scale(1,1.1)", transformOrigin: "50% 92%", opacity: 1, filter: glow("rgba(80,255,150,.7)"), offset: 0.55 },
      { transform: "scale(1,.97)", transformOrigin: "50% 92%", offset: 0.75 },
      { transform: "scale(1,1)", transformOrigin: "50% 92%", filter: NONE }], { duration: 900, easing: "cubic-bezier(.2,.8,.3,1)" });
    for (let i = 0; i < 10; i++) {
      const x = rnd(40, 160), c = i % 2 ? "#4DFF9A" : "#2ED67A";
      part(fx, "▲", { color: c, fontSize: `${rnd(9, 15)}px`, textShadow: `0 0 8px ${c}` },
        [{ transform: `translate(${x}px,150px)`, opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: `translate(${x + rnd(-8, 8)}px,${rnd(5, 40)}px)`, opacity: 0 }],
        { duration: rnd(900, 1300), delay: rnd(250, 900), easing: "ease-out" });
    }
  },
  fire(img, fx) {
    const k: Keyframe[] = [];
    for (let i = 0; i <= 10; i++) k.push({ transform: `scale(${i % 2 ? 1.05 : 0.97},${i % 2 ? 0.96 : 1.05})`, filter: glow(`rgba(255,${120 + (i % 3) * 30},40,${i === 0 ? 0 : 0.85})`, 14 + (i % 2) * 6) });
    k[10] = { transform: "scale(1,1)", filter: NONE };
    img.animate(k, { duration: 1500, easing: "ease-in-out" });
    for (let i = 0; i < 20; i++) {
      const x = rnd(60, 135), d = rnd(3, 6), c = ["#FFD25A", "#FF8A3C", "#FF5A2C", "#7FD4FF"][i % 4];
      part(fx, "", { width: `${d}px`, height: `${d}px`, borderRadius: "50%", background: c, boxShadow: `0 0 6px 2px ${c}` },
        [{ transform: `translate(${x}px,120px)`, opacity: 0 }, { opacity: 1, offset: 0.2 },
          { transform: `translate(${x + rnd(-15, 15)}px,${rnd(60, 80)}px)`, offset: 0.6 },
          { transform: `translate(${x + rnd(-25, 25)}px,${rnd(0, 30)}px)`, opacity: 0 }],
        { duration: rnd(900, 1400), delay: rnd(0, 800), easing: "ease-out" });
    }
  },
  diamond(img, fx, box) {
    img.animate([
      { transform: "perspective(500px) rotateY(0) scale(1)", filter: NONE },
      { transform: "perspective(500px) rotateY(-25deg) scale(1.05)", filter: glow("rgba(160,220,255,.9)", 14), offset: 0.35 },
      { transform: "perspective(500px) rotateY(20deg) scale(1.05)", filter: glow("rgba(200,170,255,.9)", 18), offset: 0.7 },
      { transform: "perspective(500px) rotateY(0) scale(1)", filter: NONE }], { duration: 1400, easing: "ease-in-out" });
    shine(box, img, { delay: 350, duration: 900 });
    sparkles(fx, 12, ["#FF7A7A", "#FFD25A", "#7CFF8A", "#5AD1FF", "#C08AFF", "#fff"], { r1: 40, r2: 85, delay: 200 });
  },
  gp100(img, fx) {
    img.animate([
      { transform: "scale(.55)", filter: NONE },
      { transform: "scale(1.18)", filter: glow("rgba(150,110,255,.95)", 18), offset: 0.45 },
      { transform: "scale(.96)", offset: 0.7 },
      { transform: "scale(1)", filter: NONE }], { duration: 800, easing: "cubic-bezier(.2,.8,.3,1)" });
    ring(fx, 110, "rgba(160,120,255,.9)", 1.7, 900, 250, 3);
    ring(fx, 110, "rgba(160,120,255,.9)", 1.7, 900, 500, 3);
    for (let i = 0; i < 5; i++) {
      const x = rnd(40, 140);
      part(fx, "+GP", { color: "#FFD25A", fontSize: `${rnd(11, 14)}px`, fontWeight: "800", letterSpacing: ".5px", textShadow: "0 0 8px rgba(255,210,90,.9), 0 1px 2px #000" },
        [{ transform: `translate(${x}px,110px) scale(.6)`, opacity: 0 }, { transform: `translate(${x}px,80px) scale(1)`, opacity: 1, offset: 0.3 }, { transform: `translate(${x + rnd(-10, 10)}px,${rnd(0, 25)}px) scale(1)`, opacity: 0 }],
        { duration: 1300, delay: 300 + i * 160, easing: "ease-out" });
    }
  },
  trophy(img, fx, box) {
    img.animate([
      { transform: "translateY(26px) scale(.8)", filter: NONE },
      { transform: "translateY(-10px) scale(1.08)", filter: glow("rgba(245,198,107,.95)", 18), offset: 0.55 },
      { transform: "translateY(0) scale(1)", filter: NONE }], { duration: 1000, easing: "cubic-bezier(.2,.8,.3,1)" });
    rays(box, "rgba(255,214,120,.5)", 1800);
    shine(box, img, { delay: 700, duration: 750 });
    const c = ["#FFE9A8", "#F5C66B", "#D9A441", "#fff"];
    for (let i = 0; i < 24; i++) {
      const x = rnd(10, 182), w = rnd(4, 7);
      part(fx, "", { width: `${w}px`, height: `${w * 1.7}px`, borderRadius: "1px", background: c[i % 4] },
        [{ transform: `translate(${x}px,-10px) rotate(0)`, opacity: 0 }, { opacity: 1, offset: 0.1 }, { transform: `translate(${x + rnd(-20, 20)}px,${rnd(160, 200)}px) rotate(${rnd(-540, 540)}deg)`, opacity: 0 }],
        { duration: rnd(1200, 1800), delay: rnd(300, 900), easing: "ease-in" });
    }
  },
  eye(img, fx, box) {
    img.animate([
      { transform: "scale(1)", filter: NONE },
      { transform: "scale(1.06)", filter: glow("rgba(90,180,255,.9)", 16), offset: 0.4 },
      { transform: "scale(1)", filter: NONE }], { duration: 1300, easing: "ease-in-out" });
    shine(box, img, { delay: 100, duration: 1100, color: "rgba(120,210,255,.9)" });
    for (let k = 0; k < 3; k++) ring(fx, 60, "rgba(110,200,255,.9)", 2.6, 1100, 200 + k * 300);
  },
  chat(img, fx) {
    img.animate([
      { transform: "translateY(0) scale(1,1)" }, { transform: "translateY(-14px) scale(.96,1.05)", offset: 0.3 },
      { transform: "translateY(0) scale(1.07,.93)", offset: 0.5 }, { transform: "translateY(-5px) scale(1)", offset: 0.7 },
      { transform: "translateY(0) scale(1,1)" }], { duration: 900, easing: "ease-out" });
    for (let i = 0; i < 9; i++) {
      const d = rnd(6, 10), c = ["#7FD4FF", "#A98BFF", "#fff"][i % 3], x = rnd(120, 160);
      part(fx, "", { width: `${d}px`, height: `${d}px`, borderRadius: "50%", background: c, boxShadow: `0 0 8px 2px ${c}` },
        [{ transform: `translate(${x - 30}px,70px) scale(.3)`, opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: `translate(${x + rnd(0, 25)}px,${rnd(5, 35)}px) scale(1)`, opacity: 0 }],
        { duration: rnd(900, 1300), delay: 250 + i * 90, easing: "ease-out" });
    }
  },
  smile(img, fx, box) {
    img.animate([
      { transform: "rotate(0) translateY(0)" }, { transform: "rotate(-10deg) translateY(-6px)", offset: 0.3 },
      { transform: "rotate(4deg) translateY(2px)", offset: 0.6 }, { transform: "rotate(0) translateY(0)" }], { duration: 900, easing: "ease-in-out" });
    shine(box, img, { delay: 500, duration: 650 });
    [[136, 82], [78, 80]].forEach(([x, y], k) =>
      part(fx, "✦", { color: "#fff", fontSize: "22px", textShadow: "0 0 10px #9fe0ff, 0 0 4px #fff" },
        [{ transform: `translate(${x}px,${y}px) scale(0) rotate(0)`, opacity: 0 }, { transform: `translate(${x}px,${y}px) scale(1.3) rotate(90deg)`, opacity: 1, offset: 0.5 }, { transform: `translate(${x}px,${y}px) scale(0) rotate(180deg)`, opacity: 0 }],
        { duration: 650, delay: 750 + k * 220, easing: "ease-in-out" }));
  },
  heart(img, fx) {
    img.animate([
      { transform: "scale(1)", filter: NONE }, { transform: "scale(1.18)", filter: glow("rgba(255,60,90,.9)", 16), offset: 0.15 },
      { transform: "scale(1)", offset: 0.3 }, { transform: "scale(1.12)", filter: glow("rgba(255,60,90,.9)", 12), offset: 0.45 },
      { transform: "scale(1)", filter: NONE, offset: 0.65 }, { transform: "scale(1)", filter: NONE }], { duration: 1300, easing: "ease-in-out" });
    for (let i = 0; i < 9; i++) {
      const x = rnd(35, 160), c = ["#FF4D6D", "#FF8AA8", "#E5484D"][i % 3];
      part(fx, "♥", { color: c, fontSize: `${rnd(12, 20)}px`, textShadow: `0 0 8px ${c}` },
        [{ transform: `translate(${x}px,120px) scale(.4)`, opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: `translate(${x + rnd(-20, 20)}px,${rnd(-10, 25)}px) scale(1.1)`, opacity: 0 }],
        { duration: 1500, delay: rnd(150, 800), easing: "ease-out" });
    }
  },
};

/** True when this pack/sticker has an effect. */
export function hasStickerFx(packId: string, id: string): boolean {
  return packId === "investure" && id in FX;
}

function play(id: string, img: HTMLImageElement | null, fx: HTMLElement | null, box: HTMLElement | null) {
  if (!img || !fx || !box || reducedMotion() || typeof img.animate !== "function") return;
  img.getAnimations().forEach((a) => a.cancel());
  FX[id]?.(img, fx, box);
}

/** A sticker in the chat that plays its effect on arrival (new messages only) and on tap. */
export function AnimatedSticker({ messageId, at, id, src, label }: { messageId: string; at: number; id: string; src: string; label: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const fxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (played.has(messageId) || at < OPENED_AT - 3000 || document.visibilityState !== "visible") return;
    played.add(messageId);
    const img = imgRef.current;
    if (!img) return;
    const go = () => play(id, imgRef.current, fxRef.current, boxRef.current);
    if (img.complete) go();
    else img.addEventListener("load", go, { once: true });
  }, [messageId, at, id]);

  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); play(id, imgRef.current, fxRef.current, boxRef.current); }}
      aria-label={`${label}. Tap to play`}
      className="relative block w-[132px] h-[132px] select-none [-webkit-tap-highlight-color:transparent] outline-none focus-visible:ring-2 focus-visible:ring-blue/60 rounded-2xl"
    >
      <div ref={boxRef} className="absolute inset-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={imgRef} src={src} alt={label} loading="lazy" draggable={false} className="relative block w-full h-full object-contain" />
      </div>
      <div ref={fxRef} aria-hidden className="pointer-events-none absolute -inset-[30px] overflow-visible z-10" />
    </button>
  );
}
