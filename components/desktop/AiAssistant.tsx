"use client";

import { recentConversation } from "@/lib/companionConversation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Folder, RotateCcw, X } from "lucide-react";

type ChatSource = {
  id: string;
  title: string;
  section: string;
};

type ChatMode = "cloudflare-lora" | "cloudflare-llm" | "ollama";

type ChatTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
  streaming?: boolean;
  modelLabel?: string;
};

type PastelTone = "lavender" | "sky" | "amber";

type CardAttachment = {
  key: string;
  tags: Array<{ label: string; tone: PastelTone }>;
  cta: {
    label: string;
    folderName: string;
    section: string;
  };
};

function chooseStarters(groups: string[][]) {
  return groups.map(group => group[Math.floor(Math.random() * group.length)]);
}

const INITIAL_TURN: ChatTurn = {
  id: "welcome",
  role: "assistant",
  content:
    "Hey, I’m Jarvis, Azwar’s desk bot. I know his projects, his ambitions, and what he means by “one last commit.” What would you like to know?",
};

export function openAzwarAi(opener?: HTMLElement | null, question?: string) {
  window.dispatchEvent(new CustomEvent("open-azwar-ai", { detail: { opener, question } }));
}

export function CompanionContactButton() {
  return <button type="button" aria-haspopup="dialog" onClick={event => openAzwarAi(event.currentTarget)}>
    Chat with Jarvis
  </button>;
}

export function emitCompanionMood(mood: "thinking" | "happy" | "curious" | "idle") {
  window.dispatchEvent(new CustomEvent("azwar-ai-mood", { detail: { mood } }));
}

function emitChatState(open: boolean, dialog?: HTMLDialogElement | null) {
  const rect = open && dialog ? dialog.getBoundingClientRect() : null;
  window.dispatchEvent(
    new CustomEvent("azwar-ai-state", {
      detail: {
        open,
        left: rect?.left ?? 0,
        top: rect?.top ?? 0,
      },
    }),
  );
}

function MiniRobotAvatarSvg() {
  return (
    <svg width="22" height="22" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <line x1="14" y1="3.2" x2="14" y2="6.5" stroke="#D9ECFF" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="14" cy="2.6" r="1.7" fill="#7BF2FF" />
      <rect x="3.5" y="12.5" width="2.5" height="5" rx="1.2" fill="#C9E2FF" />
      <rect x="22" y="12.5" width="2.5" height="5" rx="1.2" fill="#C9E2FF" />
      <rect x="5.2" y="6.5" width="17.6" height="14.6" rx="7.3" fill="#F6FAFF" />
      <rect x="7.4" y="9.4" width="13.2" height="8.8" rx="4.4" fill="#0B182C" />
      <path d="M10 13.7C10.5 12.6 11.9 12.6 12.4 13.7" stroke="#66EEFF" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M15.6 13.7C16.1 12.6 17.5 12.6 18 13.7" stroke="#66EEFF" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M12.5 15.8C13.2 16.6 14.8 16.6 15.5 15.8" stroke="#66EEFF" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M10 22.4C10 21.6 11.8 21.1 14 21.1C16.2 21.1 18 21.6 18 22.4V24.2H10V22.4Z" fill="#DCEBFF" />
    </svg>
  );
}

const MODE_SUBTITLES: Record<ChatMode, string> = {
  "ollama": "Ollama",
  "cloudflare-lora": "Workers AI · LoRA",
  "cloudflare-llm": "Workers AI",
};

// Only attach a folder card when the conversation specifically touches one of the 4 desktop project folders
const PROJECT_CARDS: Record<string, CardAttachment> = {
  "project-unimove": {
    key: "project-unimove",
    tags: [
      { label: "Kotlin", tone: "lavender" },
      { label: "Jetpack Compose", tone: "sky" },
      { label: "Firebase", tone: "amber" },
    ],
    cta: { label: "View UniMove Folder", folderName: "UniMove", section: "#projects" },
  },
  "project-jomeco": {
    key: "project-jomeco",
    tags: [
      { label: "Kotlin", tone: "lavender" },
      { label: "TensorFlow Lite", tone: "amber" },
      { label: "CameraX & Room", tone: "sky" },
    ],
    cta: { label: "View JomEco Folder", folderName: "JomEco", section: "#projects" },
  },
  "project-portfolio-azwarme": {
    key: "project-portfolio",
    tags: [
      { label: "Next.js 16", tone: "sky" },
      { label: "AWS Lambda", tone: "amber" },
      { label: "DynamoDB", tone: "lavender" },
    ],
    cta: { label: "View Portfolio Folder", folderName: "Portfolio", section: "#projects" },
  },
  "project-product-system": {
    key: "project-product-system",
    tags: [
      { label: "PHP", tone: "lavender" },
      { label: "SQL Schema", tone: "sky" },
      { label: "Inventory CRUD", tone: "amber" },
    ],
    cta: { label: "View Product System Folder", folderName: "Product system", section: "#projects" },
  },
};

function pickProjectAttachment(
  turn: ChatTurn,
  prevUserText: string | undefined,
  shownKeys: Set<string>,
): CardAttachment | null {
  if (turn.streaming || !turn.sources || turn.sources.length === 0 || !prevUserText) {
    return null;
  }
  const q = prevUserText.toLowerCase();
  const asksAboutProject =
    /\b(unimove|jomeco|portfolio|aws|lambda|product system|android app|mobile app|fyp)\b/.test(q);
  if (!asksAboutProject) return null;

  const primaryId = turn.sources[0].id;
  const card = PROJECT_CARDS[primaryId];
  if (!card || shownKeys.has(card.key)) return null;
  shownKeys.add(card.key);
  return card;
}

function renderInlineTokens(text: string): ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;
  const parts = text.split(pattern);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={idx} className="os-ios-code">{part.slice(1, -1)}</code>;
    }
    if (/^https?:\/\//.test(part)) {
      const clean = part.replace(/[.,;!?]+$/, "");
      const trailing = part.slice(clean.length);
      return (
        <Fragment key={idx}>
          <a href={clean} target="_blank" rel="noopener noreferrer" className="os-ios-inline-link">
            {clean.replace(/^https?:\/\/(www\.)?/, "")}
          </a>
          {trailing}
        </Fragment>
      );
    }
    if (/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(part)) {
      return (
        <a key={idx} href={`mailto:${part}`} className="os-ios-inline-link">
          {part}
        </a>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function FormattedMessage({ content, isUser }: { content: string; isUser: boolean }) {
  if (isUser) return <p>{content}</p>;

  const blocks = content.split(/\n{2,}/).filter((b) => b.trim().length > 0);
  if (blocks.length === 0) return <p>{content}</p>;

  return (
    <div className="os-ios-prose">
      {blocks.map((block, bIdx) => (
        <p key={bIdx}>{renderInlineTokens(block)}</p>
      ))}
    </div>
  );
}

export default function AiAssistant({ starterGroups }: { starterGroups: string[][] }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const tokenRef = useRef<string | null>(null);
  const turnSeq = useRef(0);
  const sendRef = useRef<((question: string) => Promise<void>) | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([INITIAL_TURN]);
  const [starters, setStarters] = useState(starterGroups.map(group => group[0]));
  const [input, setInput] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [waitingFirstToken, setWaitingFirstToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [configuredModel, setConfiguredModel] = useState("");
  const [modelId, setModelId] = useState("");
  const [mode, setMode] = useState<ChatMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheetOffset, setSheetOffset] = useState({ x: 0, y: 0 });

  async function ensureSessionToken(forceRefresh = false): Promise<string | null> {
    if (tokenRef.current && !forceRefresh) return tokenRef.current;
    try {
      const res = await fetch("/api/chat", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { token?: string; configuredModel?: string };
      setConfiguredModel(data.configuredModel ?? "");
      if (typeof data.token === "string" && data.token) {
        tokenRef.current = data.token;
        return data.token;
      }
      return null;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    function handleOpen(event: Event) {
      const custom = event as CustomEvent<{ opener?: HTMLElement | null; question?: string }>;
      const dialog = dialogRef.current;
      if (dialog && !dialog.open) {
        setStarters(chooseStarters(starterGroups));
        handleResize();
        if (window.matchMedia("(max-width: 899px), (pointer: coarse)").matches) dialog.showModal();
        else dialog.show();
        requestAnimationFrame(() => emitChatState(true, dialog));
        void ensureSessionToken();
      }
      const question = custom.detail?.question;
      if (question) setTimeout(() => void sendRef.current?.(question), 80);
    }
    function handleClose() {
      dialogRef.current?.close();
    }
    function handleResize() {
      const dialog = dialogRef.current;
      const viewport = window.visualViewport;
      if (dialog && viewport) {
        dialog.style.setProperty("--chat-height", viewport.height + "px");
        dialog.style.setProperty("--chat-top", viewport.offsetTop + "px");
      }
      if (dialog?.open) emitChatState(true, dialog);
    }
    window.visualViewport?.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("scroll", handleResize);
    window.addEventListener("open-azwar-ai", handleOpen);
    window.addEventListener("close-azwar-ai", handleClose);
    window.addEventListener("resize", handleResize);
    return () => {
      window.visualViewport?.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("scroll", handleResize);
      window.removeEventListener("open-azwar-ai", handleOpen);
      window.removeEventListener("close-azwar-ai", handleClose);
      window.removeEventListener("resize", handleResize);
    };
  }, [starterGroups]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      emitChatState(true, dialog);
    }
  }, [sheetOffset]);

  useEffect(() => {
    const feed = feedRef.current;
    if (feed) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [turns, waitingFirstToken]);

  function closeDialog() {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
  }

  function handleAttachmentAction(cta: CardAttachment["cta"]) {
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".os-folder-button"));
    const match = buttons.find(
      (btn) =>
        btn.querySelector(".os-folder-label")?.textContent?.trim().toLowerCase() ===
        cta.folderName.toLowerCase(),
    );
    if (match) {
      closeDialog();
      match.click();
      return;
    }

    closeDialog();
    const target = document.querySelector(cta.section);
    if (target) {
      target.scrollIntoView({ behavior: "smooth" });
      window.history.pushState(null, "", cta.section);
    }
  }

  async function sendQuestion(rawQuestion: string) {
    const question = rawQuestion.trim();
    if (!question || busy) return;

    turnSeq.current += 1;
    const userTurn: ChatTurn = {
      id: `u-${turnSeq.current}`,
      role: "user",
      content: question,
    };

    const historyPayload = recentConversation(turns.filter(t => t.id !== "welcome" && !t.streaming));

    setTurns((prev) => [...prev, userTurn]);
    setInput("");
    setError(null);
    setBusy(true);
    setWaitingFirstToken(true);
    emitCompanionMood("thinking");

    try {
      let token = await ensureSessionToken();

      async function postChat(activeToken: string | null) {
        return fetch("/api/chat", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Chat-Token": activeToken || "",
          },
          body: JSON.stringify({
            message: question,
            history: historyPayload,
            website: honeypot,
            stream: true,
          }),
        });
      }

      let response = await postChat(token);
      if (response.status === 401) {
        const errJson = (await response.json().catch(() => ({}))) as { code?: string };
        if (errJson.code === "TOKEN_EXPIRED") {
          token = await ensureSessionToken(true);
          response = await postChat(token);
        }
      }

      if (!response.ok) {
        const errJson = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || "Unable to reach assistant right now.");
      }

      const contentType = response.headers.get("content-type") || "";
      turnSeq.current += 1;
      const replyId = `a-${turnSeq.current}`;

      if (contentType.includes("text/event-stream") && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let startedBubble = false;
        let finished = false;
        let modelLabel: string | undefined;
        let pendingSources: ChatSource[] | undefined;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;

            try {
              const evt = JSON.parse(jsonStr) as {
                type: "meta" | "delta" | "done";
                mode?: ChatMode;
                model?: string;
                sources?: ChatSource[];
                text?: string;
              };

              if (evt.type === "meta") {
                if (evt.mode) setMode(evt.mode);
                setModelId(evt.model ?? "");
                modelLabel = evt.mode && evt.model ? MODE_SUBTITLES[evt.mode] + " · " + evt.model : undefined;
                pendingSources = evt.sources;
              } else if (evt.type === "delta" && evt.text) {
                const chunkText = evt.text;
                if (!startedBubble) {
                  startedBubble = true;
                  setWaitingFirstToken(false);
                  setTurns((prev) => [
                    ...prev,
                    {
                      id: replyId,
                      role: "assistant",
                      content: chunkText,
                      sources: pendingSources,
                      modelLabel,
                      streaming: true,
                    },
                  ]);
                } else {
                  setTurns((prev) =>
                    prev.map((t) =>
                      t.id === replyId ? { ...t, content: t.content + chunkText } : t,
                    ),
                  );
                }
              } else if (evt.type === "done") {
                finished = true;
                setWaitingFirstToken(false);
                setTurns((prev) =>
                  prev.map((t) => (t.id === replyId ? { ...t, streaming: false } : t)),
                );
              }
            } catch {
              // ignore partial line
            }
          }
        }

        if (!finished || !startedBubble) throw new Error("Reply interrupted. Please try again.");
        emitCompanionMood("happy");
      } else {
        const data = (await response.json()) as {
          reply?: string;
          sources?: ChatSource[];
          mode?: ChatMode;
          model?: string;
        };
        if (data.mode) setMode(data.mode);
        setModelId(data.model ?? "");
        setWaitingFirstToken(false);
        emitCompanionMood("happy");
        setTurns((prev) => [
          ...prev,
          {
            id: replyId,
            role: "assistant",
            content: data.reply || "No answer returned.",
            sources: data.sources,
            modelLabel: data.mode && data.model ? MODE_SUBTITLES[data.mode] + " · " + data.model : undefined,
          },
        ]);
      }
    } catch (err) {
      setTurns((prev) => prev.filter((turn) => !turn.streaming && turn.id !== userTurn.id));
      setInput(question);
      setWaitingFirstToken(false);
      emitCompanionMood("curious");
      setError(err instanceof Error ? err.message : "Request failed. Please try again.");
    } finally {
      setWaitingFirstToken(false);
      setBusy(false);
    }
  }

  useEffect(() => {
    sendRef.current = sendQuestion;
  });

  function startHeaderDrag(event: React.PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    if (window.matchMedia("(max-width: 899px), (pointer: coarse)").matches) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: sheetOffset.x,
      baseY: sheetOffset.y,
    };
  }

  function moveHeaderDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    setSheetOffset({
      x: Math.max(-window.innerWidth + 560, Math.min(148, drag.baseX + dx)),
      y: Math.max(-68, Math.min(window.innerHeight - 540, drag.baseY + dy)),
    });
  }

  function endHeaderDrag() {
    dragRef.current = null;
  }

  const shownCardKeys = new Set<string>();

  return (
    <dialog
      ref={dialogRef}
      className="os-ai-dialog"
      aria-labelledby="azwar-ai-title"
      style={{ transform: `translate3d(${sheetOffset.x}px, ${sheetOffset.y}px, 0)` }}
      onClose={() => {
        emitChatState(false, null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          closeDialog();
        }
      }}
    >
      <div
        className="os-ios-header"
        onPointerDown={startHeaderDrag}
        onPointerMove={moveHeaderDrag}
        onPointerUp={endHeaderDrag}
        onPointerCancel={endHeaderDrag}
      >
        <span className="os-ios-grabber" aria-hidden="true" />
        <div className="os-ios-header-row">
          <div className="os-ios-identity">
            <span className="os-ios-avatar" aria-hidden="true">
              <MiniRobotAvatarSvg />
              <i className="os-ios-dot" />
            </span>
            <div className="os-ios-titles">
              <strong id="azwar-ai-title">Jarvis · Experimental</strong>
              <span>{process.env.NODE_ENV !== "development" ? "Online" : mode ? [MODE_SUBTITLES[mode], modelId].filter(Boolean).join(" · ") : configuredModel ? "Ollama · " + configuredModel : "Azwar’s desk companion"}</span>
            </div>
          </div>
          <div className="os-ios-actions">
            <button
              type="button"
              className="os-ios-icon-btn"
              aria-label="Reset conversation"
              title="Reset conversation"
              disabled={busy}
              onClick={(event) => {
                event.currentTarget.blur();
                setMode(null);
                setModelId("");
                setTurns([INITIAL_TURN]);
                setStarters(chooseStarters(starterGroups));
                setInput("");
                setError(null);
              }}
            >
              <RotateCcw size={13.5} strokeWidth={2.1} />
            </button>
            <button
              type="button"
              className="os-ios-icon-btn"
              aria-label="Close AI assistant"
              onClick={(event) => {
                event.currentTarget.blur();
                closeDialog();
              }}
            >
              <X size={15} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>

      <div className="os-ai-body">
        <div ref={feedRef} className="os-ai-feed" role="log" aria-live="polite">
          {turns.map((turn, idx) => {
            const prevUser =
              idx > 0 && turns[idx - 1]?.role === "user" ? turns[idx - 1].content : undefined;
            const attachment =
              turn.role === "assistant"
                ? pickProjectAttachment(turn, prevUser, shownCardKeys)
                : null;
            return (
              <div key={turn.id} className={`os-ai-bubble os-ai-${turn.role}`}>
                <FormattedMessage content={turn.content} isUser={turn.role === "user"} />
                {process.env.NODE_ENV === "development" && turn.modelLabel && <small className="os-ai-model-label">{turn.modelLabel}</small>}
                {attachment && (
                  <div className="os-ios-card-footer">
                    <div className="os-ios-tags" aria-label="Technologies">
                      {attachment.tags.map((tag) => (
                        <span key={tag.label} className={`os-ios-tag os-ios-tag-${tag.tone}`}>
                          {tag.label}
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="os-ios-folder-cta"
                      onClick={(event) => {
                        event.currentTarget.blur();
                        handleAttachmentAction(attachment.cta);
                      }}
                    >
                      <Folder size={13.5} strokeWidth={2} aria-hidden="true" />
                      <span>{attachment.cta.label}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {waitingFirstToken && (
            <div className="os-ai-bubble os-ai-assistant os-ai-typing" aria-label="Azwar AI is typing">
              <span className="os-ios-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
          )}
        </div>

        {error && (
          <p className="os-ai-error" role="alert">
            {error}
          </p>
        )}

        <div className="os-ios-composer-dock">
          {turns.length === 1 && <div className="os-ios-quickbar" aria-label="Quick topics">
            {starters.map((question) => (
              <button
                key={question}
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.currentTarget.blur();
                  void sendQuestion(question);
                }}
              >
                {question}
              </button>
            ))}
          </div>}

          <form
            className="os-ai-form"
            onSubmit={(event) => {
              event.preventDefault();
              void sendQuestion(input);
            }}
          >
            <input
              type="text"
              name="website"
              value={honeypot}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              className="os-ai-hp"
              onChange={(event) => setHoneypot(event.target.value)}
            />
            <input
              ref={inputRef}
              type="text"
              value={input}
              maxLength={1600}
              placeholder="Message Azwar AI..."
              aria-label="Message Azwar AI"
              enterKeyHint="send"
              readOnly={busy}
              onChange={(event) => setInput(event.target.value)}
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send message"
              onClick={(event) => event.currentTarget.blur()}
            >
              <ArrowUp size={15} strokeWidth={2.6} aria-hidden="true" />
            </button>
          </form>
        </div>
      </div>
    </dialog>
  );
}
