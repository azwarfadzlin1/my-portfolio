"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useMotionValue, useReducedMotion, useSpring } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import { openAzwarAi } from "./AiAssistant";
import type { CompanionMood } from "./RobotCanvas";

// The 3D scene is large, so it loads only in the browser and only after the page is idle.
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
    return { target: resume, hint: { text: "Azwar's resume. He is graduating soon and ready for full-time roles!" } };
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

// If WebGL is unavailable, fall back to a plain round button instead of breaking the page.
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
  const chatOpenRef = useRef(false);

  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 70, damping: 16, mass: 0.9 });
  const sy = useSpring(y, { stiffness: 70, damping: 16, mass: 0.9 });

  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [hint, setHint] = useState<Hint | null>(null);
  const [side, setSide] = useState<"left" | "right">("left");
  const [vert, setVert] = useState<"home" | "up" | "down">("home");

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
    } = {};
    let currentTarget: Element | null = null;
    let raf = 0;
    let lastX = 0;
    let lastY = 0;
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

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

    const goTo = (el: Element) => {
      if (reduced || !finePointer.matches || !wrap.isConnected) return;
      const r = el.getBoundingClientRect();
      const own = wrap.getBoundingClientRect();
      const w = own.width;
      const h = own.height;
      const homeLeft = own.left - sx.get();
      const homeTop = own.top - sy.get();
      let left = r.left - w - 8;
      if (left < 8) left = r.right + 8;
      left = clamp(left, 8, window.innerWidth - w - 8);
      const top = clamp(r.top + r.height / 2 - h / 2, 40, window.innerHeight - h - 90);
      x.set(left - homeLeft);
      y.set(top - homeTop);
      setSide(left + w / 2 > 300 ? "left" : "right");
      // Near the top of the screen the bubble opens below the robot so it is never clipped.
      setVert(top < 190 ? "down" : "up");
    };

    const leaveTarget = () => {
      currentTarget = null;
      setHint(null);
      goHome();
      if (moodRef.current === "curious") moodRef.current = "idle";
    };

    const poke = () => {
      if (moodRef.current === "sleepy") moodRef.current = "idle";
      window.clearTimeout(timers.idle);
      timers.idle = window.setTimeout(() => {
        if (moodRef.current === "idle" && !chatOpenRef.current) moodRef.current = "sleepy";
      }, 45_000);
    };

    // Eyes and head follow the cursor.
    const onMove = (event: PointerEvent) => {
      poke();
      lastX = event.clientX;
      lastY = event.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = wrap.getBoundingClientRect();
        pointerRef.current = {
          x: clamp((lastX - (r.left + r.width / 2)) / 450, -1, 1),
          y: clamp((r.top + r.height / 2 - lastY) / 320, -1, 1),
        };
      });
    };

    // Walk over to interesting things when the mouse lingers on them.
    const onOver = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || chatOpenRef.current) return;
      const found = event.target instanceof Element ? hintFor(event.target) : null;
      if (!found) return;
      window.clearTimeout(timers.home);
      if (currentTarget === found.target) return;
      window.clearTimeout(timers.hover);
      timers.hover = window.setTimeout(() => {
        currentTarget = found.target;
        moodRef.current = "curious";
        goTo(found.target);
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
      if (currentTarget) timers.home = window.setTimeout(leaveTarget, 2600);
    };

    const onWrapEnter = () => {
      window.clearTimeout(timers.home);
      if (!currentTarget && !chatOpenRef.current) flashMood("wave", 1600);
    };
    const onWrapLeave = () => {
      if (currentTarget) timers.home = window.setTimeout(leaveTarget, 1800);
    };

    // The chat panel tells the robot when it is thinking or has answered.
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
      const open = Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open);
      chatOpenRef.current = open;
      if (open) {
        window.clearTimeout(timers.hover);
        window.clearTimeout(timers.home);
        currentTarget = null;
        setHint(null);
        goHome();
        flashMood("wave", 1800);
      } else {
        moodRef.current = "idle";
      }
    };

    // Celebrate when someone downloads the resume.
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[download]") : null;
      if (!link) return;
      flashMood("celebrate", 3600);
      showHint({ text: "Great choice! Azwar's resume is on its way." }, 4500);
    };

    // Point out each section once as the visitor scrolls (this also works on phones).
    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = entry.target.id;
          if (seen.has(id) || chatOpenRef.current || currentTarget) continue;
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

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("keydown", poke);
    window.addEventListener("scroll", poke, { passive: true });
    window.addEventListener("azwar-ai-mood", onMood);
    window.addEventListener("azwar-ai-state", onChatState);
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("click", onClick);
    wrap.addEventListener("pointerenter", onWrapEnter);
    wrap.addEventListener("pointerleave", onWrapLeave);

    // Load the 3D robot after the page has settled, then say hello once per visit.
    timers.boot = window.setTimeout(() => {
      let stored = false;
      let greeted = false;
      try {
        stored = sessionStorage.getItem(HIDE_KEY) === "1";
        greeted = sessionStorage.getItem(GREETED_KEY) === "1";
      } catch {
        // Storage can be blocked; the robot simply behaves as if it is the first visit.
      }
      if (stored) {
        setHidden(true);
        return;
      }
      setReady(true);
      poke();
      if (!greeted) {
        timers.greet = window.setTimeout(() => {
          try {
            sessionStorage.setItem(GREETED_KEY, "1");
          } catch {
            // ignore
          }
          if (chatOpenRef.current || currentTarget) return;
          flashMood("wave", 2200);
          showHint({ text: "Hi! I'm Azwar's AI buddy. Click me to chat, or look around and I'll point things out." }, 7000);
        }, 4500);
      }
    }, 1200);

    return () => {
      window.removeEventListener("pointermove", onMove);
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

  if (hidden) return null;

  return (
    <motion.div ref={wrapRef} className="os-companion" style={{ x: sx, y: sy }}>
      {hint && (
        <div className="os-companion-bubble" data-side={side} data-vert={vert} role="status">
          <p>{hint.text}</p>
          {hint.ask && (
            <button
              type="button"
              className="os-companion-ask"
              onClick={() => {
                const question = hint.ask?.question;
                setHint(null);
                openAzwarAi(bodyRef.current, question);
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
        aria-label="Chat with Azwar's AI assistant"
        aria-haspopup="dialog"
        onClick={(event) => {
          if (chatOpenRef.current) window.dispatchEvent(new Event("close-azwar-ai"));
          else openAzwarAi(event.currentTarget);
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
            <RobotCanvas mood={moodRef} pointer={pointerRef} reduced={reduced} />
          </CanvasBoundary>
        )}
      </button>
      <button
        type="button"
        className="os-companion-hide"
        aria-label="Hide the AI companion for this visit"
        onClick={() => {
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
