"use client";

import { useEffect, useRef, useState } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "framer-motion";
import { DeskKitten, openAzwarAi } from "./AiAssistant";
import type { CompanionMood } from "./RobotCanvas";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export default function AiCompanion() {
  const reduced = Boolean(useReducedMotion());
  const wrapRef = useRef<HTMLDivElement>(null);
  const [mood, setMood] = useState<CompanionMood>("idle");
  const chatOpenRef = useRef(false);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragCooldownRef = useRef(0);
  const dragSessionRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    homeLeft: number;
    homeTop: number;
    w: number;
    h: number;
    moved: boolean;
  } | null>(null);

  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isPeeking, setIsPeeking] = useState(false);
  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const wrap = element;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 900px)");
    let lastActivity = performance.now();
    let cursor: { x: number; y: number } | undefined;
    let roaming = false;
    let parked = { x: 0, y: 0 };
    let flashTimer = 0;

    const flash = (mood: CompanionMood) => {
      window.clearTimeout(flashTimer);
      setMood(mood);
      flashTimer = window.setTimeout(() => {
        setMood(current => current === mood ? "idle" : current);
      }, 1500);
    };

    function stopRoaming() {
      if (!roaming) return;
      roaming = false;
      delete wrap.dataset.walking;
      x.stop();
      y.stop();
    }

    function activity() {
      lastActivity = performance.now();
      stopRoaming();
      if (wrap.dataset.mood === "sleepy") setMood("idle");
    }

    function onMove(event: PointerEvent) {
      if (event.pointerType !== "mouse" || reduced) return;
      cursor = { x: event.clientX, y: event.clientY };
      const rect = wrap.getBoundingClientRect();
      wrap.style.setProperty("--look", clamp((cursor.x - rect.left - rect.width / 2) / 30, -4, 4) + "px");

    }

    function stroll() {
      const now = performance.now();
      if (document.hidden || !document.hasFocus() || roaming || now - lastActivity < 1800 ||
          now < dragCooldownRef.current || chatOpenRef.current || dragSessionRef.current ||
          wrap.matches(":has(:focus-visible)") || (fine.matches && wrap.matches(":hover")) || document.querySelector("dialog[open], input:focus, textarea:focus, [contenteditable=true]:focus")) return;
      // Pick a clear landing spot. Checking the entire path traps the cat
      // between full-width sections on phones.
      const rect = wrap.getBoundingClientRect();
      const obstacles = Array.from(document.querySelectorAll(
        "a, button, input, textarea, .os-dock, .os-status-bar, h1, h2, h3, p, li"
      )).filter(el => !wrap.contains(el)).map(el => el.getBoundingClientRect())
        .filter(r => r.width && r.height && r.bottom > 0 && r.top < innerHeight);
      if (cursor) obstacles.push(new DOMRect(cursor.x - 24, cursor.y - 24, 48, 48));
      const maxX = innerWidth - rect.width - 6;
      const maxY = innerHeight - rect.height - 12;
      if (maxX < 6 || maxY < 52) return;
      for (let attempt = 0; attempt < 64; attempt++) {
        const left = 6 + Math.random() * (maxX - 6);
        const top = 52 + Math.random() * (maxY - 52);
        const dx = left - rect.left;
        const dy = top - rect.top;
        const distance = Math.hypot(dx, dy);
        if (distance < 80) continue;
        if (obstacles.some(r => r.right > left + 10 && r.left < left + rect.width - 10 &&
            r.bottom > top + 8 && r.top < top + rect.height - 8)) continue;
        roaming = true;
        wrap.dataset.walking = "true";
        const options = { duration: clamp(distance / 155, 1, 4), ease: "easeInOut" as const };
        animate(x, x.get() + dx, options);
        animate(y, y.get() + dy, { ...options, onComplete: stopRoaming });
        break;
      }
    }

    const onMood = (event: Event) => {
      const mood = (event as CustomEvent<{ mood: CompanionMood }>).detail.mood;
      if (mood === "thinking" || mood === "idle") setMood(mood);
      else flash(mood);
    };
    const onChatState = (event: Event) => {
      activity();
      const { open, left, top } = (event as CustomEvent<{ open: boolean; left: number; top: number }>).detail;
      const peek = open && left >= 110 && fine.matches && !reduced;
      if (open && !chatOpenRef.current) {
        parked = { x: x.get(), y: y.get() };
        if (peek) flash("wave");
      }
      chatOpenRef.current = open;
      setIsPeeking(peek);
      const rect = wrap.getBoundingClientRect();
      const homeLeft = rect.left - x.get();
      const homeTop = rect.top - y.get();
      const targetX = peek ? left - rect.width * 0.75 - homeLeft : parked.x;
      const targetY = peek ? top - rect.height * 0.48 - homeTop : parked.y;
      const options = { duration: reduced ? 0 : 0.32, ease: "easeOut" as const };
      animate(x, clamp(targetX, 8 - homeLeft, innerWidth - rect.width - 8 - homeLeft), options);
      animate(y, clamp(targetY, 36 - homeTop, innerHeight - rect.height - 8 - homeTop), options);
    };
    const onResize = () => {
      activity();
      if (!chatOpenRef.current) {
        x.jump(0);
        y.jump(0);
      }
    };
    const greet = () => {
      activity();
      if (!chatOpenRef.current && !draggingRef.current) flash("wave");
    };
    const timer = reduced ? undefined : window.setInterval(stroll, 7000);
    wrap.addEventListener("pointerenter", greet);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("azwar-ai-mood", onMood);
    window.addEventListener("azwar-ai-state", onChatState);
    const events = ["scroll", "keydown", "pointerdown", "focusin", "visibilitychange"];
    events.forEach(name => document.addEventListener(name, activity, true));
    return () => {
      stopRoaming();
      window.clearInterval(timer);
      window.clearTimeout(flashTimer);
      wrap.removeEventListener("pointerenter", greet);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("azwar-ai-mood", onMood);
      window.removeEventListener("azwar-ai-state", onChatState);
      events.forEach(name => document.removeEventListener(name, activity, true));
    };
  }, [reduced, x, y]);

  function handlePointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClickRef.current = false;
    x.stop();
    y.stop();
    const wrap = wrapRef.current;
    if (!wrap) return;
    const own = wrap.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: x.get(),
      originY: y.get(),
      homeLeft: own.left - x.get(),
      homeTop: own.top - y.get(),
      w: own.width,
      h: own.height,
      moved: false,
    };
  }

  function handlePointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;

    if (!session.moved && Math.hypot(dx, dy) > 6) {
      session.moved = true;
      draggingRef.current = true;
      setMood("happy");
      setIsPeeking(false);
      setIsDragging(true);
    }

    if (session.moved) {
      const rawLeft = session.homeLeft + session.originX + dx;
      const rawTop = session.homeTop + session.originY + dy;
      const clampedLeft = clamp(rawLeft, 8, window.innerWidth - session.w - 8);
      const clampedTop = clamp(rawTop, 36, window.innerHeight - session.h - 14);
      const nextX = clampedLeft - session.homeLeft;
      const nextY = clampedTop - session.homeTop;
      x.set(nextX);
      y.set(nextY);
    }
  }

  function handlePointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragSessionRef.current = null;

    if (session.moved) {
      suppressClickRef.current = true;
      draggingRef.current = false;
      dragCooldownRef.current = performance.now() + 12000;
      setMood("wave");
      window.setTimeout(() => {
        setMood(current => current === "wave" ? "idle" : current);
      }, 1400);
      setIsDragging(false);
      event.currentTarget.blur();
    }
  }


  return (
    <motion.div
      ref={wrapRef}
      className="os-companion"
      data-mood={mood}
      data-dragging={isDragging ? "true" : undefined}
      data-peeking={isPeeking ? "true" : undefined}
      style={{ x, y }}
    >
      <button
        title="Chat with Azwar’s AI · Drag to move"
        type="button"
        className="os-companion-body"
        aria-label="Drag or tap to chat with Azwar's AI companion"
        aria-haspopup="dialog"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onClick={(event) => {
          event.currentTarget.blur();
          if (event.detail && suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          if (chatOpenRef.current) window.dispatchEvent(new Event("close-azwar-ai"));
          else openAzwarAi(null);
        }}
      >
        <DeskKitten />
      </button>
    </motion.div>
  );
}
