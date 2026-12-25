"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import { openAzwarAi } from "./AiAssistant";
import type { CompanionMood } from "./RobotCanvas";

const RobotCanvas = dynamic(() => import("./RobotCanvas"), { ssr: false });

const HIDE_KEY = "azwar-companion-hidden";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

class CanvasBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function AiCompanion() {
  const reduced = Boolean(useReducedMotion());
  const wrapRef = useRef<HTMLDivElement>(null);
  const moodRef = useRef<CompanionMood>("idle");
  const pointerRef = useRef({ x: 0, y: 0 });
  const motionRef = useRef<{ vx: number; vy: number; dragging?: boolean; peeking?: boolean }>({ vx: 0, vy: 0, dragging: false, peeking: false });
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
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isPeeking, setIsPeeking] = useState(false);
  useEffect(() => {
    if (hidden) return;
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
      moodRef.current = mood;
      flashTimer = window.setTimeout(() => {
        if (moodRef.current === mood) moodRef.current = "idle";
      }, 1500);
    };

    function stopRoaming() {
      if (!roaming) return;
      roaming = false;
      x.stop();
      y.stop();
      motionRef.current.vx = motionRef.current.vy = 0;
    }

    function activity() {
      lastActivity = performance.now();
      stopRoaming();
      if (moodRef.current === "sleepy") moodRef.current = "idle";
    }

    function onMove(event: PointerEvent) {
      activity();
      if (event.pointerType !== "mouse" || reduced) return;
      cursor = { x: event.clientX, y: event.clientY };
      const rect = wrap.getBoundingClientRect();
      pointerRef.current = {
        x: clamp((cursor.x - rect.left - rect.width / 2) / 500, -1, 1),
        y: clamp((rect.top + rect.height / 2 - cursor.y) / 400, -1, 1),
      };
    }

    function stroll() {
      const now = performance.now();
      if (document.hidden || !document.hasFocus() || !fine.matches || now - lastActivity < 4000 ||
          now < dragCooldownRef.current || chatOpenRef.current || dragSessionRef.current ||
          wrap.matches(":hover, :focus-within") || document.querySelector("dialog[open], input:focus, textarea:focus, [contenteditable=true]:focus")) return;
      if (now - lastActivity > 45000) {
        moodRef.current = "sleepy";
        return;
      }

      // Check the entire swept rectangle, including the gap between destinations.
      const rect = wrap.getBoundingClientRect();
      const obstacles = Array.from(document.querySelectorAll(
        "a, button, .os-widget, .os-dock, .os-project-rail, h1, h2, h3, p, input, textarea"
      )).filter(el => !wrap.contains(el)).map(el => el.getBoundingClientRect())
        .filter(r => r.width && r.height);
      if (cursor) obstacles.push(new DOMRect(cursor.x - 130, cursor.y - 130, 260, 260));
      for (let attempt = 0; attempt < 12; attempt++) {
        const angle = Math.random() * Math.PI * 2;
        const distance = 65 + Math.random() * 90;
        const dx = Math.cos(angle) * distance;
        const dy = Math.sin(angle) * distance;
        const left = rect.left + dx;
        const top = rect.top + dy;
        if (left < 10 || top < 52 || left + rect.width > innerWidth - 10 ||
            top + rect.height > innerHeight - 12) continue;
        // Stay in the side margins or along the bottom, away from the reading area.
        if (left + rect.width > innerWidth * 0.23 && left < innerWidth * 0.77 &&
            top < innerHeight - rect.height - 80) continue;
        // Leave the transparent canvas border out of the collision test.
        const inset = rect.width * 0.14;
        if (obstacles.some(r => r.right - inset > Math.min(rect.left, left) &&
            r.left + inset < Math.max(rect.left, left) + rect.width &&
            r.bottom - 6 > Math.min(rect.top, top) &&
            r.top + 6 < Math.max(rect.top, top) + rect.height)) continue;

        roaming = true;
        const options = { duration: distance / 75, ease: "easeInOut" as const };
        animate(x, x.get() + dx, { ...options, onUpdate: () => {
          motionRef.current.vx = clamp(x.getVelocity() / 220, -1, 1);
          motionRef.current.vy = clamp(y.getVelocity() / 220, -1, 1);
        }, onComplete: stopRoaming });
        animate(y, y.get() + dy, options);
        break;
      }
    }

    const onMood = (event: Event) => {
      const mood = (event as CustomEvent<{ mood: CompanionMood }>).detail.mood;
      if (mood === "thinking" || mood === "idle") moodRef.current = mood;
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
      motionRef.current.peeking = peek;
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
    const boot = window.setTimeout(() => {
      try {
        if (sessionStorage.getItem(HIDE_KEY) === "1") {
          setHidden(true);
          return;
        }
      } catch { /* Storage can be disabled. */ }
      setReady(true);
    }, 300);
    const timer = reduced ? undefined : window.setInterval(stroll, 8500);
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
      window.clearTimeout(boot);
      window.clearTimeout(flashTimer);
      wrap.removeEventListener("pointerenter", greet);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("azwar-ai-mood", onMood);
      window.removeEventListener("azwar-ai-state", onChatState);
      events.forEach(name => document.removeEventListener(name, activity, true));
    };
  }, [hidden, reduced, x, y]);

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
      motionRef.current.dragging = true;
      motionRef.current.peeking = false;
      moodRef.current = "happy";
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
      motionRef.current.dragging = false;
      motionRef.current.vx = 0;
      motionRef.current.vy = 0;
      dragCooldownRef.current = performance.now() + 60000;
      moodRef.current = "wave";
      window.setTimeout(() => {
        if (moodRef.current === "wave") moodRef.current = "idle";
      }, 1400);
      setIsDragging(false);
      event.currentTarget.blur();
    }
  }

  if (hidden) return null;

  return (
    <motion.div
      ref={wrapRef}
      className="os-companion"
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
        {ready && (
          <CanvasBoundary
            fallback={
              <span className="os-companion-fallback">
                <Sparkles size={26} aria-hidden="true" />
              </span>
            }
          >
            <span className="os-companion-scene">
              <RobotCanvas mood={moodRef} pointer={pointerRef} motion={motionRef} reduced={reduced} />
            </span>
          </CanvasBoundary>
        )}
      </button>
      <button
        type="button"
        className="os-companion-hide"
        aria-label="Hide the AI companion for this visit"
        onClick={(event) => {
          event.currentTarget.blur();
          try {
            sessionStorage.setItem(HIDE_KEY, "1");
          } catch {
            // ignore
          }
          setHidden(true);
        }}
      >
        <X size={12} aria-hidden="true" />
      </button>
    </motion.div>
  );
}
