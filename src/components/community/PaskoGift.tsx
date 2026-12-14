"use client";

/* Pasko surprise gift: a wrapped gift in the chat that opens (on each viewer's
 * own phone) to one of 10 Christmas stickers, each with its own little effect.
 * Effects are drawn here with the Web Animations API on top of a still WebP, so
 * nothing extra is stored or downloaded. Phones set to "reduce motion" get the
 * still pictures only. */

import { useEffect, useRef, useState } from "react";
import { PASKO_GIFT_ICON, PASKO_GIFT_IMG, PASKO_STICKERS, paskoSrc, type PaskoSticker } from "@/lib/stickers";

const OPENED_KEY = "investure.paskoOpened";
const SEEN_KEY = "investure.paskoSeen";
const MAX_OPENED = 400;

function readOpened(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(OPENED_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function isOpened(id: string): boolean {
  return readOpened().includes(id);
}

function markOpened(id: string) {
  try {
    const next = [id, ...readOpened().filter((x) => x !== id)].slice(0, MAX_OPENED);
    localStorage.setItem(OPENED_KEY, JSON.stringify(next));
  } catch {
    /* private mode: stays open until reload */
  }
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ---------- effects ---------- */

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
// Particle layer is the 132px sticker plus 30px on every side.
const CX = 96;

function part(fx: HTMLElement, html: string, style: Partial<CSSStyleDeclaration>, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  const s = document.createElement("span");
  s.style.position = "absolute";
  s.style.left = "0";
  s.style.top = "0";
  s.style.pointerEvents = "none";
  s.style.willChange = "transform, opacity";
  s.textContent = html;
  Object.assign(s.style, style);
  fx.appendChild(s);
  const an = s.animate(frames, { fill: "both", ...opts });
  an.onfinish = () => s.remove();
  an.oncancel = () => s.remove();
}

type Fx = (fx: HTMLElement, img: HTMLElement, box: HTMLElement) => void;

const BODY: Record<string, [Keyframe[], KeyframeAnimationOptions]> = {
  santa: [[{ transform: "scale(.3) translateY(30px)", opacity: 0 }, { transform: "scale(1.12) translateY(-6px)", opacity: 1, offset: 0.55 }, { transform: "scale(.95)", offset: 0.75 }, { transform: "scale(1)" }], { duration: 800, easing: "cubic-bezier(.2,.8,.3,1)" }],
  parol: [[{ transform: "scale(.6)", filter: "drop-shadow(0 0 0 rgba(255,210,90,0))" }, { transform: "scale(1.15)", filter: "drop-shadow(0 0 18px rgba(255,210,90,.95))", offset: 0.4 }, { transform: "scale(1)", filter: "drop-shadow(0 0 8px rgba(255,120,90,.7))", offset: 0.7 }, { transform: "scale(1)", filter: "drop-shadow(0 0 0 rgba(255,210,90,0))" }], { duration: 1600, easing: "ease-in-out" }],
  gingerbread: [[0, -9, 8, -7, 6, -4, 3, 0, 0].map((d) => ({ transform: `rotate(${d}deg)` })), { duration: 900, easing: "ease-in-out" }],
  reindeer: [[[0, 0], [-5, -4], [5, 4], [-3, -2], [2, 1], [0, 0]].map(([x, r]) => ({ transform: `translateX(${x}px) rotate(${r}deg)` })), { duration: 1000, easing: "ease-in-out" }],
  "simbang-gabi": [[{ transform: "scale(1,1)" }, { transform: "scale(1.08,.92)" }, { transform: "scale(.95,1.06)" }, { transform: "scale(1.03,.97)" }, { transform: "scale(1,1)" }], { duration: 1100, easing: "ease-in-out" }],
  "peso-coin": [[{ transform: "translateY(0)" }, { transform: "translateY(-16px) rotate(-3deg)", offset: 0.3 }, { transform: "translateY(0)", offset: 0.5 }, { transform: "translateY(-7px) rotate(2deg)", offset: 0.65 }, { transform: "translateY(0)", offset: 0.8 }, { transform: "translateY(0)" }], { duration: 1000, easing: "ease-out" }],
  "party-tree": [[0, -8, 8, -6, 5, 0].map((d) => ({ transform: `rotate(${d}deg)` })), { duration: 1400, easing: "ease-in-out" }],
  "sleepy-santa": [[{ transform: "scale(1)" }, { transform: "scale(1.04) translateY(-2px)" }, { transform: "scale(1)" }], { duration: 1800, easing: "ease-in-out" }],
  hamon: [[{ transform: "translateY(0)" }, { transform: "translateY(-16px) rotate(-3deg)", offset: 0.3 }, { transform: "translateY(0)", offset: 0.5 }, { transform: "translateY(-7px) rotate(2deg)", offset: 0.65 }, { transform: "translateY(0)", offset: 0.8 }, { transform: "translateY(0)" }], { duration: 900, easing: "ease-out" }],
  "new-year": [[{ transform: "scale(.6)" }, { transform: "scale(1.15)" }, { transform: "scale(1)" }], { duration: 700, easing: "cubic-bezier(.2,.8,.3,1)" }],
};

const PARTICLES: Record<string, Fx> = {
  santa(fx) {
    for (let i = 0; i < 22; i++) {
      const x = rnd(20, 170), d = rnd(4, 9);
      part(fx, "", { width: `${d}px`, height: `${d}px`, borderRadius: "50%", background: "#fff", boxShadow: "0 0 6px #fff" },
        [{ transform: `translate(${x}px,${rnd(-10, 40)}px)`, opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: `translate(${x + rnd(-25, 25)}px,${rnd(150, 200)}px)`, opacity: 0 }],
        { duration: rnd(1200, 2000), delay: rnd(0, 500), easing: "ease-in" });
    }
  },
  parol(fx) {
    const c = ["#FFD25A", "#FF5A5A", "#5AD1FF", "#7CFF8A", "#FF8AE5"];
    for (let i = 0; i < 16; i++) {
      const a = rnd(0, 6.28), r = rnd(60, 95);
      part(fx, "✦", { color: c[i % 5], fontSize: `${rnd(10, 18)}px`, textShadow: "0 0 8px currentColor" },
        [{ transform: `translate(${CX}px,80px) scale(0)`, opacity: 0 }, { transform: `translate(${CX + Math.cos(a) * r}px,${80 + Math.sin(a) * r}px) scale(1.2)`, opacity: 1, offset: 0.5 }, { transform: `translate(${CX + Math.cos(a) * r * 1.1}px,${80 + Math.sin(a) * r * 1.1}px) scale(0)`, opacity: 0 }],
        { duration: 1400, delay: rnd(0, 400), easing: "ease-out" });
    }
  },
  gingerbread(fx) {
    for (let i = 0; i < 14; i++) {
      const x = rnd(70, 130), d = rnd(4, 8);
      part(fx, "", { width: `${d}px`, height: `${d * 0.8}px`, borderRadius: "40%", background: ["#B9773E", "#8E5427", "#D99A5B"][i % 3] },
        [{ transform: `translate(${x}px,120px) rotate(0)`, opacity: 1 }, { transform: `translate(${x + rnd(-40, 40)}px,${rnd(185, 215)}px) rotate(${rnd(-300, 300)}deg)`, opacity: 0 }],
        { duration: rnd(700, 1100), delay: rnd(100, 500), easing: "cubic-bezier(.3,0,.8,.6)" });
    }
  },
  reindeer(fx) {
    const c = ["#FF4D4D", "#FFD84D", "#4DFF88", "#4DB8FF", "#FF7AE0"];
    for (let i = 0; i < 18; i++) {
      const x = rnd(50, 145), y = rnd(70, 140), d = rnd(6, 10);
      part(fx, "", { width: `${d}px`, height: `${d}px`, borderRadius: "50%", background: c[i % 5], boxShadow: `0 0 10px 3px ${c[i % 5]}`, transform: `translate(${x}px,${y}px)` },
        [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 0.1, offset: 0.35 }, { opacity: 1, offset: 0.55 }, { opacity: 0.1, offset: 0.75 }, { opacity: 0 }],
        { duration: 1500, delay: rnd(0, 300) });
    }
  },
  "simbang-gabi"(fx) {
    for (let i = 0; i < 6; i++) {
      const x = rnd(55, 140);
      part(fx, "", { width: "16px", height: "26px", borderRadius: "50%", background: "rgba(255,255,255,.55)", filter: "blur(4px)" },
        [{ transform: `translate(${x}px,70px) scale(.6)`, opacity: 0 }, { opacity: 0.9, offset: 0.3 }, { transform: `translate(${x + rnd(-15, 15)}px,0px) scale(1.4)`, opacity: 0 }],
        { duration: 1600, delay: rnd(0, 600), easing: "ease-out" });
    }
    for (let i = 0; i < 7; i++) {
      const x = rnd(50, 145);
      part(fx, "♥", { color: ["#FF5A7A", "#FF8AA8", "#E5484D"][i % 3], fontSize: `${rnd(12, 20)}px` },
        [{ transform: `translate(${x}px,110px) scale(.4)`, opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: `translate(${x + rnd(-20, 20)}px,${rnd(-10, 20)}px) scale(1.1)`, opacity: 0 }],
        { duration: 1500, delay: rnd(200, 700), easing: "ease-out" });
    }
  },
  "peso-coin"(fx) {
    for (let i = 0; i < 16; i++) {
      const x = rnd(15, 175), d = rnd(12, 20);
      part(fx, "₱", { width: `${d}px`, height: `${d}px`, borderRadius: "50%", background: "radial-gradient(circle at 35% 30%,#FFF1A8,#F5C66B 55%,#C98B1E)", color: "#9A6A10", fontSize: `${d * 0.6}px`, fontWeight: "800", display: "grid", placeItems: "center", lineHeight: "1", boxShadow: "0 1px 3px rgba(0,0,0,.4)" },
        [{ transform: `translate(${x}px,-10px) rotateY(0)`, opacity: 0 }, { opacity: 1, offset: 0.1 }, { transform: `translate(${x + rnd(-10, 10)}px,${rnd(170, 205)}px) rotateY(720deg)`, opacity: 0 }],
        { duration: rnd(900, 1400), delay: rnd(0, 600), easing: "cubic-bezier(.4,0,1,1)" });
    }
  },
  "party-tree"(fx) {
    for (let i = 0; i < 9; i++) {
      const x = rnd(25, 170);
      part(fx, i % 2 ? "♪" : "♫", { color: ["#FFD25A", "#FF6B8A", "#6BD1FF"][i % 3], fontSize: `${rnd(16, 24)}px`, fontWeight: "700", textShadow: "0 1px 2px rgba(0,0,0,.5)" },
        [{ transform: `translate(${x}px,130px) rotate(-15deg)`, opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: `translate(${x + rnd(-25, 25)}px,${rnd(-5, 30)}px) rotate(15deg)`, opacity: 0 }],
        { duration: 1500, delay: rnd(0, 700), easing: "ease-out" });
    }
  },
  "sleepy-santa"(fx) {
    for (let i = 0; i < 4; i++) {
      part(fx, "Z", { color: "#CFE3FF", fontSize: `${14 + i * 5}px`, fontWeight: "800", fontFamily: "Georgia, serif", textShadow: "0 0 6px rgba(150,190,255,.8)" },
        [{ transform: "translate(125px,55px) scale(.5)", opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: `translate(${150 + i * 6}px,${-5 - i * 4}px) scale(1.1) rotate(-12deg)`, opacity: 0 }],
        { duration: 1800, delay: i * 350, easing: "ease-out" });
    }
  },
  hamon(fx, _img, box) {
    // A glint across the ham only: the moving band sits in a round clip.
    const clip = document.createElement("span");
    Object.assign(clip.style, { position: "absolute", inset: "12% 10% 30%", borderRadius: "50%", overflow: "hidden", pointerEvents: "none", mixBlendMode: "overlay" });
    const sh = document.createElement("span");
    Object.assign(sh.style, { position: "absolute", inset: "0", background: "linear-gradient(115deg,transparent 35%,rgba(255,255,255,.85) 50%,transparent 65%)" });
    clip.appendChild(sh);
    box.appendChild(clip);
    const an = sh.animate([{ transform: "translateX(-120%)" }, { transform: "translateX(120%)" }], { duration: 900, delay: 250, easing: "ease-in-out", fill: "both" });
    an.onfinish = () => clip.remove();
    an.oncancel = () => clip.remove();
    for (let i = 0; i < 6; i++) {
      const a = rnd(0, 6.28);
      part(fx, "✦", { color: "#FFF3C4", fontSize: `${rnd(10, 16)}px`, textShadow: "0 0 8px #FFD25A" },
        [{ transform: `translate(${CX + Math.cos(a) * 55}px,${75 + Math.sin(a) * 45}px) scale(0)`, opacity: 0 }, { transform: `translate(${CX + Math.cos(a) * 65}px,${75 + Math.sin(a) * 55}px) scale(1.2)`, opacity: 1, offset: 0.5 }, { transform: `translate(${CX + Math.cos(a) * 70}px,${75 + Math.sin(a) * 60}px) scale(0)`, opacity: 0 }],
        { duration: 900, delay: rnd(300, 700) });
    }
  },
  "new-year"(fx) {
    const c = ["#FFD25A", "#FF5A5A", "#5AFF8C", "#5AC8FF", "#FF8AE5"];
    [[50, 40], [145, 35], [96, 15]].forEach(([cx, cy], k) => {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * 6.28, r = rnd(35, 55);
        part(fx, "", { width: "5px", height: "5px", borderRadius: "50%", background: c[(i + k) % 5], boxShadow: `0 0 8px 2px ${c[(i + k) % 5]}` },
          [{ transform: `translate(${cx}px,${cy}px)`, opacity: 1 }, { transform: `translate(${cx + Math.cos(a) * r}px,${cy + Math.sin(a) * r + 10}px)`, opacity: 0 }],
          { duration: 1000, delay: k * 300, easing: "cubic-bezier(.1,.7,.3,1)" });
      }
    });
  },
};

function confetti(fx: HTMLElement) {
  const c = ["#FFD25A", "#E5484D", "#4DFF88", "#4DB8FF", "#FF8AE5", "#fff"];
  for (let i = 0; i < 34; i++) {
    const a = rnd(0, 6.28), r = rnd(50, 110), w = rnd(4, 8);
    part(fx, "", { width: `${w}px`, height: `${w * 1.6}px`, borderRadius: "2px", background: c[i % 6] },
      [{ transform: `translate(${CX}px,90px) rotate(0)`, opacity: 1 }, { transform: `translate(${CX + Math.cos(a) * r}px,${90 + Math.sin(a) * r - 30}px) rotate(${rnd(-360, 360)}deg)`, opacity: 1, offset: 0.6 }, { transform: `translate(${CX + Math.cos(a) * r * 1.1}px,${90 + Math.sin(a) * r + 40}px) rotate(${rnd(-540, 540)}deg)`, opacity: 0 }],
      { duration: rnd(900, 1300), easing: "cubic-bezier(.15,.7,.4,1)" });
  }
}

/** Play one sticker's effect (body motion + particles). */
function playEffect(id: string, img: HTMLElement | null, fx: HTMLElement | null, box: HTMLElement | null) {
  if (!img || !fx || !box || reducedMotion() || typeof img.animate !== "function") return;
  const body = BODY[id];
  if (body) img.animate(body[0], body[1]);
  PARTICLES[id]?.(fx, img, box);
}

/* ---------- chat message ---------- */

export function PaskoGiftMessage({ messageId, sticker, from }: { messageId: string; sticker: PaskoSticker; from: string }) {
  const [opened, setOpened] = useState(false);
  const [opening, setOpening] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const fxRef = useRef<HTMLDivElement>(null);
  const wiggle = useRef<Animation | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const justOpened = useRef(false);

  // Opened state lives on this device only.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from localStorage after mount
    if (isOpened(messageId)) setOpened(true);
  }, [messageId]);

  // Wrapped gifts wiggle now and then to invite a tap.
  useEffect(() => {
    const img = imgRef.current;
    if (opened || opening || !img || reducedMotion() || typeof img.animate !== "function") return;
    wiggle.current = img.animate(
      [{ transform: "rotate(0)" }, { transform: "rotate(0)", offset: 0.82 }, { transform: "rotate(-7deg)", offset: 0.85 }, { transform: "rotate(6deg)", offset: 0.88 }, { transform: "rotate(-4deg)", offset: 0.91 }, { transform: "rotate(2deg)", offset: 0.94 }, { transform: "rotate(0)" }],
      { duration: 3200, iterations: Infinity, delay: Math.random() * 1500 },
    );
    return () => wiggle.current?.cancel();
  }, [opened, opening]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // Right after opening, the sticker image has swapped in: play its effect.
  useEffect(() => {
    if (!opened || !justOpened.current) return;
    justOpened.current = false;
    playEffect(sticker.id, imgRef.current, fxRef.current, boxRef.current);
  }, [opened, sticker.id]);

  function open() {
    if (opening) return;
    markOpened(messageId);
    const img = imgRef.current;
    wiggle.current?.cancel();
    if (reducedMotion() || !img || typeof img.animate !== "function") {
      setOpened(true);
      return;
    }
    setOpening(true);
    img.animate(
      [{ transform: "rotate(0) scale(1)" }, { transform: "rotate(-10deg) scale(1.03)" }, { transform: "rotate(10deg) scale(1.06)" }, { transform: "rotate(-12deg) scale(1.1)" }, { transform: "rotate(12deg) scale(1.14)" }, { transform: "rotate(-6deg) scale(1.2)" }, { transform: "rotate(0) scale(1.35)", opacity: 0 }],
      { duration: 750, easing: "ease-in", fill: "forwards" },
    );
    timer.current = setTimeout(() => {
      img.getAnimations().forEach((a) => a.cancel());
      const box = boxRef.current, fx = fxRef.current;
      if (box && fx) {
        const fl = document.createElement("span");
        Object.assign(fl.style, { position: "absolute", left: "50%", top: "45%", width: "20px", height: "20px", borderRadius: "50%", pointerEvents: "none", background: "radial-gradient(circle,#fff,rgba(255,230,150,.6) 40%,transparent 70%)" });
        box.appendChild(fl);
        const an = fl.animate([{ transform: "translate(-50%,-50%) scale(1)", opacity: 1 }, { transform: "translate(-50%,-50%) scale(14)", opacity: 0 }], { duration: 550, easing: "ease-out", fill: "both" });
        an.onfinish = () => fl.remove();
        confetti(fx);
      }
      justOpened.current = true;
      setOpening(false);
      setOpened(true);
    }, 720);
  }

  function onTap(e: React.MouseEvent) {
    e.stopPropagation();
    if (!opened) open();
    else playEffect(sticker.id, imgRef.current, fxRef.current, boxRef.current);
  }

  return (
    <div className="flex flex-col items-center select-none">
      <button
        type="button"
        onClick={onTap}
        aria-label={opened ? `${sticker.label}. Tap to play again` : `Pasko gift from ${from}. Tap to open`}
        className="relative block w-[132px] h-[132px] [-webkit-tap-highlight-color:transparent] outline-none focus-visible:ring-2 focus-visible:ring-blue/60 rounded-2xl"
      >
        <div ref={boxRef} className="absolute inset-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={opened ? paskoSrc(sticker.id) : PASKO_GIFT_IMG}
            alt=""
            loading="lazy"
            draggable={false}
            className="block w-full h-full object-contain"
            style={{ transformOrigin: "50% 80%" }}
          />
        </div>
        <div ref={fxRef} aria-hidden className="pointer-events-none absolute -inset-[30px] overflow-visible z-10" />
      </button>
      <span className={opened ? "text-[10px] text-text-subtle -mt-0.5" : "text-[10px] font-semibold text-[#F5C66B] -mt-0.5"}>
        {opened ? `🎁 from ${from}` : "Tap to open"}
      </span>
    </div>
  );
}

/* ---------- sticker tray tab ---------- */

export function paskoTabSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markPaskoTabSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function PaskoGiftPane({ onSend }: { onSend: () => void }) {
  return (
    <div className="px-3 pb-3 pt-1">
      <button
        type="button"
        onClick={onSend}
        className="w-full flex items-center gap-3 text-left rounded-2xl px-3 py-2 border border-[#F5C66B]/35 bg-[linear-gradient(135deg,rgba(229,72,77,.18),rgba(245,198,107,.14))] hover:border-[#F5C66B] active:scale-[.98] transition"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={PASKO_GIFT_ICON} alt="" className="w-14 h-14 object-contain shrink-0" />
        <span className="min-w-0">
          <span className="block text-[13px] font-semibold text-text">Send a Pasko gift</span>
          <span className="block text-[11px] text-text-muted">They tap it to see what&apos;s inside</span>
        </span>
      </button>
      <p className="text-[10px] text-text-subtle mt-2.5 mb-1.5 px-0.5">Could be any of these 10</p>
      <div className="grid grid-cols-5 gap-1">
        {PASKO_STICKERS.map((s) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={s.id} src={paskoSrc(s.id)} alt="" loading="lazy" className="w-full aspect-square object-contain grayscale brightness-[.55] opacity-70" />
        ))}
      </div>
    </div>
  );
}
