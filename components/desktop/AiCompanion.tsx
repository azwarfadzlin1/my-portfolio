"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useMotionValue, useReducedMotion, useSpring } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import { openAzwarAi } from "./AiAssistant";
import type { CompanionMood } from "./RobotCanvas";

const RobotCanvas = dynamic(() => import("./RobotCanvas"), { ssr: false });

type Hint = { text: string; ask?: { label: string; question: string } };

const HIDE_KEY = "azwar-companion-hidden";
const GREETED_KEY = "azwar-companion-greeted";

const SECTION_HINTS: Record<string, string> = {
  projects: "These are Azwar's projects. Open a folder, or ask me about one!",
  experience: "This is his FIUU internship. Ask me about the Playwright automation!",
  certificates: "He is an AWS Certified Cloud Practitioner. Ask me for more.",
  contact: "Interested in hiring Azwar? Say hi!",
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function hintFor(el: Element): { target: Element; hint: Hint } | null {
  const folder = el.closest(".os-folder-button");
  if (folder) {
    const name = folder.querySelector(".os-folder-label")?.textContent?.trim() || "this project";
    return {
      target: folder,
      hint: {
        text: `${name}? Nice pick! Open it, or let me tell you the story.`,
        ask: { label: `Ask about ${name}`, question: `Tell me about ${name}` },
      },
    };
  }
  const resume = el.closest(".os-resume-link");
  if (resume) {
    return { target: resume, hint: { text: "Azwar's resume — graduating soon & ready for full-time roles!" } };
  }
  const contact = el.closest(".os-contact-links a");
  if (contact) {
    return {
      target: contact,
      hint: {
        text: "Hiring? Say hi! Azwar is open to full-time roles.",
        ask: { label: "Is he available?", question: "Is Azwar available for a full-time role?" },
      },
    };
  }
  return null;
}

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
  const bodyRef = useRef<HTMLButtonElement>(null);
  const moodRef = useRef<CompanionMood>("idle");
  const pointerRef = useRef({ x: 0, y: 0 });
  const motionRef = useRef<{ vx: number; vy: number; dragging?: boolean; peeking?: boolean }>({ vx: 0, vy: 0, dragging: false, peeking: false });
  const chatOpenRef = useRef(false);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragCooldownRef = useRef(0);
  const cursorPosRef = useRef<{ x: number; y: number; ts: number }>({ x: 0, y: 0, ts: 0 });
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
  const sx = useSpring(x, { stiffness: 52, damping: 15, mass: 1.0 });
  const sy = useSpring(y, { stiffness: 52, damping: 15, mass: 1.0 });

  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isPeeking, setIsPeeking] = useState(false);
  const [hint, setHint] = useState<Hint | null>(null);
  const [side, setSide] = useState<"left" | "right">("left");
  const [vert, setVert] = useState<"home" | "up" | "down">("home");

  function updateBubbleOrientation(left: number, top: number, w: number, h: number) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (left > vw - w - 70 && top > vh - h - 70) {
      setSide("left");
      setVert("home");
      return;
    }
    setSide(left + w / 2 > vw * 0.44 ? "left" : "right");
    setVert(top < 190 ? "down" : "up");
  }

  // Feed spring velocity into the 3D robot so it leans & swings its arms while walking
  useEffect(() => {
    let prevX = sx.get();
    let prevY = sy.get();
    let decayTimer = 0;

    const handleVelocity = () => {
      const curX = sx.get();
      const curY = sy.get();
      const dx = curX - prevX;
      const dy = curY - prevY;
      prevX = curX;
      prevY = curY;
      if (!motionRef.current.dragging) {
        motionRef.current.vx = clamp(dx / 7, -1, 1);
        motionRef.current.vy = clamp(dy / 7, -1, 1);
      }
      window.clearTimeout(decayTimer);
      decayTimer = window.setTimeout(() => {
        motionRef.current.vx = 0;
        motionRef.current.vy = 0;
      }, 90);
    };

    const unsubX = sx.on("change", handleVelocity);
    const unsubY = sy.on("change", handleVelocity);
    return () => {
      unsubX();
      unsubY();
      window.clearTimeout(decayTimer);
    };
  }, [sx, sy]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const timers: {
      boot?: number;
      greet?: number;
      idle?: number;
      flash?: number;
      hint?: number;
      hover?: number;
      home?: number;
      roam?: number;
    } = {};
    let currentTarget: Element | null = null;
    let raf = 0;
    let lastX = 0;
    let lastY = 0;
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

    const getHomeOrigin = () => {
      const own = wrap.getBoundingClientRect();
      return {
        w: own.width,
        h: own.height,
        homeLeft: own.left - sx.get(),
        homeTop: own.top - sy.get(),
        curLeft: own.left,
        curTop: own.top,
      };
    };

    const clampScreenPos = (left: number, top: number, w: number, h: number) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const safeLeft = clamp(left, 12, vw - w - 12);
      // Avoid sitting directly on top of the centered bottom dock
      const inCenterDockBand = safeLeft + w > vw * 0.3 && safeLeft < vw * 0.7;
      const maxTop = inCenterDockBand ? vh - h - 108 : vh - h - 18;
      const safeTop = clamp(top, 42, Math.max(42, maxTop));
      return { left: safeLeft, top: safeTop };
    };

    const moveToScreenPos = (targetLeft: number, targetTop: number) => {
      const { w, h, homeLeft, homeTop } = getHomeOrigin();
      const { left, top } = clampScreenPos(targetLeft, targetTop, w, h);
      x.set(left - homeLeft);
      y.set(top - homeTop);
      updateBubbleOrientation(left, top, w, h);
    };

    const flashMood = (mood: CompanionMood, ms: number) => {
      moodRef.current = mood;
      window.clearTimeout(timers.flash);
      timers.flash = window.setTimeout(() => {
        if (moodRef.current === mood) moodRef.current = "idle";
      }, ms);
    };

    const showHint = (next: Hint, ms?: number) => {
      setHint(next);
      window.clearTimeout(timers.hint);
      if (ms) timers.hint = window.setTimeout(() => setHint(null), ms);
    };

    const goHome = () => {
      x.set(0);
      y.set(0);
      setSide("left");
      setVert("home");
    };

    const goToElement = (el: Element) => {
      if (reduced || !finePointer.matches || !wrap.isConnected) return;
      const r = el.getBoundingClientRect();
      const { w, h } = getHomeOrigin();
      let left = r.left - w - 8;
      if (left < 12) left = r.right + 8;
      const top = r.top + r.height / 2 - h / 2;
      moveToScreenPos(left, top);
    };

    // Random-walk + soft cursor follow loop
    const scheduleRoam = (delayMs?: number) => {
      window.clearTimeout(timers.roam);
      if (reduced) return;
      const wait = delayMs ?? 2600 + Math.random() * 2200;
      timers.roam = window.setTimeout(() => {
        const now = performance.now();
        if (
          finePointer.matches &&
          wrap.isConnected &&
          !draggingRef.current &&
          !chatOpenRef.current &&
          !currentTarget &&
          moodRef.current !== "sleepy" &&
          now > dragCooldownRef.current
        ) {
          const { w, h, curLeft, curTop } = getHomeOrigin();
          const curCenterX = curLeft + w / 2;
          const curCenterY = curTop + h / 2;
          const cursorAge = now - cursorPosRef.current.ts;

          if (cursorPosRef.current.ts > 0 && cursorAge < 14_000) {
            // Random-walk biased toward a polite 125–200px orbit around the cursor
            const angle = Math.random() * Math.PI * 2;
            const radius = 125 + Math.random() * 75;
            const goalCenterX = cursorPosRef.current.x + Math.cos(angle) * radius;
            const goalCenterY = cursorPosRef.current.y + Math.sin(angle) * radius;
            const dx = goalCenterX - curCenterX;
            const dy = goalCenterY - curCenterY;
            const dist = Math.hypot(dx, dy);

            if (dist > 55) {
              const stepScale = Math.min(1, (110 + Math.random() * 115) / dist);
              const jitterX = (Math.random() - 0.5) * 64;
              const jitterY = (Math.random() - 0.5) * 52;
              const nextLeft = curCenterX + dx * stepScale + jitterX - w / 2;
              const nextTop = curCenterY + dy * stepScale + jitterY - h / 2;
              moveToScreenPos(nextLeft, nextTop);
            }
          } else {
            // Gentle autonomous desktop stroll when cursor is resting
            const angle = Math.random() * Math.PI * 2;
            const step = 75 + Math.random() * 115;
            const nextLeft = curLeft + Math.cos(angle) * step;
            const nextTop = curTop + Math.sin(angle) * step;
            moveToScreenPos(nextLeft, nextTop);
          }
        }
        scheduleRoam();
      }, wait);
    };

    const leaveTarget = () => {
      currentTarget = null;
      setHint(null);
      if (moodRef.current === "curious") moodRef.current = "idle";
      scheduleRoam(1400);
    };

    const poke = () => {
      if (moodRef.current === "sleepy") {
        moodRef.current = "idle";
        scheduleRoam(1200);
      }
      window.clearTimeout(timers.idle);
      timers.idle = window.setTimeout(() => {
        if (moodRef.current === "idle" && !chatOpenRef.current && !draggingRef.current) {
          moodRef.current = "sleepy";
        }
      }, 45_000);
    };

    const onMove = (event: PointerEvent) => {
      poke();
      lastX = event.clientX;
      lastY = event.clientY;
      if (event.pointerType === "mouse") {
        cursorPosRef.current = { x: event.clientX, y: event.clientY, ts: performance.now() };
      }
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = wrap.getBoundingClientRect();
        pointerRef.current = {
          x: clamp((lastX - (r.left + r.width / 2)) / 420, -1, 1),
          y: clamp((r.top + r.height / 2 - lastY) / 300, -1, 1),
        };
      });
    };

    const onOver = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || chatOpenRef.current || draggingRef.current) return;
      const found = event.target instanceof Element ? hintFor(event.target) : null;
      if (!found) return;
      window.clearTimeout(timers.home);
      if (currentTarget === found.target) return;
      window.clearTimeout(timers.hover);
      timers.hover = window.setTimeout(() => {
        if (draggingRef.current || chatOpenRef.current) return;
        currentTarget = found.target;
        moodRef.current = "curious";
        goToElement(found.target);
        showHint(found.hint);
      }, 450);
    };

    const onOut = (event: PointerEvent) => {
      const from = event.target instanceof Element ? hintFor(event.target) : null;
      if (!from) return;
      const to = event.relatedTarget instanceof Element ? hintFor(event.relatedTarget) : null;
      if (to && to.target === from.target) return;
      window.clearTimeout(timers.hover);
      window.clearTimeout(timers.home);
      if (currentTarget) timers.home = window.setTimeout(leaveTarget, 2400);
    };

    const onWrapEnter = () => {
      window.clearTimeout(timers.home);
      if (!currentTarget && !chatOpenRef.current && !draggingRef.current) flashMood("wave", 1600);
    };
    const onWrapLeave = () => {
      if (currentTarget && !draggingRef.current) timers.home = window.setTimeout(leaveTarget, 1800);
    };

    const onMood = (event: Event) => {
      const mood = (event as CustomEvent<{ mood?: string }>).detail?.mood;
      if (mood === "thinking") {
        window.clearTimeout(timers.flash);
        moodRef.current = "thinking";
      } else if (mood === "happy") flashMood("happy", 3200);
      else if (mood === "curious") flashMood("curious", 2200);
      else if (mood === "idle") moodRef.current = "idle";
    };

    const onChatState = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean; left?: number; top?: number }>).detail;
      const open = Boolean(detail?.open);
      const wasOpen = chatOpenRef.current;
      chatOpenRef.current = open;
      const isMobile = window.matchMedia("(max-width: 639px)").matches;

      if (open && !isMobile) {
        window.clearTimeout(timers.hover);
        window.clearTimeout(timers.home);
        window.clearTimeout(timers.roam);
        currentTarget = null;
        setHint(null);
        motionRef.current.peeking = true;
        setIsPeeking(true);

        // Dock behind the top-left corner of the chat card so the robot's full face, visor & waving arm peek out like the mockup!
        const { homeLeft, homeTop } = getHomeOrigin();
        const sheetLeft = detail?.left ?? window.innerWidth - 566;
        const sheetTop = detail?.top ?? 112;
        const peekLeft = clamp(sheetLeft - 88, 8, window.innerWidth - 148);
        const peekTop = clamp(sheetTop - 68, 30, window.innerHeight - 148);
        x.set(peekLeft - homeLeft);
        y.set(peekTop - homeTop);
        if (!wasOpen) flashMood("wave", 1800);
      } else {
        motionRef.current.peeking = false;
        setIsPeeking(false);
        if (!open) {
          moodRef.current = "idle";
          scheduleRoam(1600);
        }
      }
    };

    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[download]") : null;
      if (!link) return;
      flashMood("celebrate", 3600);
      showHint({ text: "Great choice! Azwar's resume is on its way." }, 4500);
    };

    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = entry.target.id;
          if (seen.has(id) || chatOpenRef.current || currentTarget || draggingRef.current) continue;
          seen.add(id);
          flashMood("wave", 1600);
          showHint({ text: SECTION_HINTS[id] }, 6000);
        }
      },
      { rootMargin: "-35% 0px -35% 0px", threshold: 0 },
    );
    for (const id of Object.keys(SECTION_HINTS)) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }

    const onResize = () => {
      if (!wrap.isConnected) return;
      const own = wrap.getBoundingClientRect();
      if (own.right > window.innerWidth || own.bottom > window.innerHeight || own.left < 0 || own.top < 30) {
        goHome();
      }
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", poke);
    window.addEventListener("scroll", poke, { passive: true });
    window.addEventListener("azwar-ai-mood", onMood);
    window.addEventListener("azwar-ai-state", onChatState);
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("click", onClick);
    wrap.addEventListener("pointerenter", onWrapEnter);
    wrap.addEventListener("pointerleave", onWrapLeave);

    timers.boot = window.setTimeout(() => {
      let stored = false;
      let greeted = false;
      try {
        stored = sessionStorage.getItem(HIDE_KEY) === "1";
        greeted = sessionStorage.getItem(GREETED_KEY) === "1";
      } catch {
        // ignore
      }
      if (stored) {
        setHidden(true);
        return;
      }
      setReady(true);
      poke();
      scheduleRoam(5500);
      if (!greeted) {
        timers.greet = window.setTimeout(() => {
          try {
            sessionStorage.setItem(GREETED_KEY, "1");
          } catch {
            // ignore
          }
          if (chatOpenRef.current || currentTarget || draggingRef.current) return;
          flashMood("wave", 2200);
          showHint(
            { text: "Hi! I'm Azwar's AI buddy. Drag me around or tap me to chat!" },
            6500,
          );
        }, 3800);
      }
    }, 1100);

    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", poke);
      window.removeEventListener("scroll", poke);
      window.removeEventListener("azwar-ai-mood", onMood);
      window.removeEventListener("azwar-ai-state", onChatState);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("click", onClick);
      wrap.removeEventListener("pointerenter", onWrapEnter);
      wrap.removeEventListener("pointerleave", onWrapLeave);
      observer.disconnect();
      cancelAnimationFrame(raf);
      for (const id of Object.values(timers)) window.clearTimeout(id);
    };
  }, [reduced, x, y, sx, sy]);

  function handlePointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const own = wrap.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: sx.get(),
      originY: sy.get(),
      homeLeft: own.left - sx.get(),
      homeTop: own.top - sy.get(),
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
      setHint(null);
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
      sx.jump(nextX);
      sy.jump(nextY);
      updateBubbleOrientation(clampedLeft, clampedTop, session.w, session.h);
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
      dragCooldownRef.current = performance.now() + 5000;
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
      style={{ x: sx, y: sy }}
    >
      {hint && !isDragging && (
        <div className="os-companion-bubble" data-side={side} data-vert={vert} role="status">
          <p>{hint.text}</p>
          {hint.ask && (
            <button
              type="button"
              className="os-companion-ask"
              onClick={(event) => {
                event.currentTarget.blur();
                const question = hint.ask?.question;
                setHint(null);
                openAzwarAi(null, question);
              }}
            >
              {hint.ask.label}
            </button>
          )}
        </div>
      )}
      <button
        ref={bodyRef}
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
          if (suppressClickRef.current) {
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
            <RobotCanvas
              mood={moodRef}
              pointer={pointerRef}
              motion={motionRef}
              reduced={reduced}
            />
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
