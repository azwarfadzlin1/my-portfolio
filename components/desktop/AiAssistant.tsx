"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Send, Sparkles, X } from "lucide-react";

type ChatSource = {
  id: string;
  title: string;
  section: string;
};

type ChatMode = "cloudflare-lora" | "cloudflare-llm" | "local-rag";

type ChatTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
};

const STARTER_PROMPTS = [
  "What did Azwar build at FIUU?",
  "Tell me about UniMove and JomEco",
  "What AWS & serverless experience does he have?",
  "Education, CGPA, and how to contact him",
];

const INITIAL_TURN: ChatTurn = {
  id: "welcome",
  role: "assistant",
  content:
    "Hi! I'm Azwar's Mini-RAG assistant. Ask me anything about his fintech work at FIUU, Android apps (UniMove & JomEco), AWS serverless architecture, UKM degree, or contact details.",
};

export function openAzwarAi(opener?: HTMLElement | null, question?: string) {
  window.dispatchEvent(new CustomEvent("open-azwar-ai", { detail: { opener, question } }));
}

// The 3D companion listens to these to show thinking / happy / curious moods.
export function emitCompanionMood(mood: "thinking" | "happy" | "curious" | "idle") {
  window.dispatchEvent(new CustomEvent("azwar-ai-mood", { detail: { mood } }));
}

function emitChatState(open: boolean) {
  window.dispatchEvent(new CustomEvent("azwar-ai-state", { detail: { open } }));
}

export function AiMenuTrigger() {
  return (
    <button
      type="button"
      className="os-ai-trigger"
      onClick={(event) => openAzwarAi(event.currentTarget)}
      aria-haspopup="dialog"
    >
      <Sparkles size={11} aria-hidden="true" />
      <span>Ask AI</span>
    </button>
  );
}

const MODE_LABELS: Record<ChatMode, string> = {
  "cloudflare-lora": "Mini-RAG + Custom LoRA",
  "cloudflare-llm": "Mini-RAG + Workers AI",
  "local-rag": "Mini-RAG (Local Grounded)",
};

export default function AiAssistant() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const tokenRef = useRef<string | null>(null);
  const turnSeq = useRef(0);
  const sendRef = useRef<((question: string) => Promise<void>) | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([INITIAL_TURN]);
  const [input, setInput] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<ChatMode>("local-rag");
  const [error, setError] = useState<string | null>(null);

  async function ensureSessionToken(forceRefresh = false): Promise<string | null> {
    if (tokenRef.current && !forceRefresh) return tokenRef.current;
    try {
      const res = await fetch("/api/chat", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { token?: string };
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
      openerRef.current = custom.detail?.opener ?? (document.activeElement as HTMLElement | null);
      const dialog = dialogRef.current;
      if (dialog && !dialog.open) {
        // Non-modal, so the page and the robot stay visible and usable behind the panel.
        dialog.show();
        emitChatState(true);
        void ensureSessionToken();
        setTimeout(() => inputRef.current?.focus(), 30);
      }
      const question = custom.detail?.question;
      if (question) setTimeout(() => void sendRef.current?.(question), 80);
    }
    function handleClose() {
      dialogRef.current?.close();
    }
    window.addEventListener("open-azwar-ai", handleOpen);
    window.addEventListener("close-azwar-ai", handleClose);
    return () => {
      window.removeEventListener("open-azwar-ai", handleOpen);
      window.removeEventListener("close-azwar-ai", handleClose);
    };
  }, []);

  useEffect(() => {
    const feed = feedRef.current;
    if (feed) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [turns, loading]);

  function closeDialog() {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
  }

  async function sendQuestion(rawQuestion: string) {
    const question = rawQuestion.trim();
    if (!question || loading) return;

    turnSeq.current += 1;
    const userTurn: ChatTurn = {
      id: `u-${turnSeq.current}`,
      role: "user",
      content: question,
    };

    const historyPayload = turns
      .filter((t) => t.id !== "welcome")
      .slice(-4)
      .map((t) => ({ role: t.role, content: t.content }));

    setTurns((prev) => [...prev, userTurn]);
    setInput("");
    setError(null);
    setLoading(true);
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
          }),
        });
      }

      let response = await postChat(token);
      let data = (await response.json()) as {
        reply?: string;
        sources?: ChatSource[];
        mode?: ChatMode;
        error?: string;
        code?: string;
      };

      // Transparently renew once if the user kept the tab open past the 2-hour token TTL
      if (response.status === 401 && data.code === "TOKEN_EXPIRED") {
        token = await ensureSessionToken(true);
        response = await postChat(token);
        data = (await response.json()) as typeof data;
      }

      if (!response.ok) {
        throw new Error(data.error || "Unable to reach assistant right now.");
      }

      if (data.mode) setMode(data.mode);
      emitCompanionMood("happy");

      turnSeq.current += 1;
      const replyId = `a-${turnSeq.current}`;
      setTurns((prev) => [
        ...prev,
        {
          id: replyId,
          role: "assistant",
          content: data.reply || "No answer returned.",
          sources: data.sources,
        },
      ]);
    } catch (err) {
      emitCompanionMood("curious");
      setError(err instanceof Error ? err.message : "Request failed. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    sendRef.current = sendQuestion;
  });

  return (
    <dialog
      ref={dialogRef}
      className="os-project-dialog os-ai-dialog"
      aria-labelledby="azwar-ai-title"
      onClose={() => {
        emitChatState(false);
        openerRef.current?.focus();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          closeDialog();
        }
      }}
    >
      <div className="os-window-bar">
        <button
          type="button"
          className="os-close"
          aria-label="Close AI assistant"
          onClick={closeDialog}
        >
          <X size={12} />
        </button>
        <span id="azwar-ai-title" className="os-ai-window-title">
          <Sparkles size={12} aria-hidden="true" />
          Azwar AI
        </span>
        <span className="os-ai-mode-badge">{MODE_LABELS[mode]}</span>
      </div>

      <div className="os-ai-body">
        <div ref={feedRef} className="os-ai-feed" role="log" aria-live="polite">
          {turns.map((turn) => (
            <div key={turn.id} className={`os-ai-bubble os-ai-${turn.role}`}>
              <p>{turn.content}</p>
              {turn.sources && turn.sources.length > 0 && (
                <div className="os-ai-sources" aria-label="Retrieved portfolio sources">
                  {turn.sources.map((src) => (
                    <a
                      key={src.id}
                      href={src.section}
                      onClick={() => closeDialog()}
                      title={`Jump to ${src.section}`}
                    >
                      {src.title}
                      <ArrowUpRight size={11} aria-hidden="true" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
          {loading && (
            <div className="os-ai-bubble os-ai-assistant os-ai-typing">
              <p>Retrieving portfolio notes…</p>
            </div>
          )}
        </div>

        {turns.length <= 2 && !loading && (
          <div className="os-ai-starters" aria-label="Suggested questions">
            {STARTER_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void sendQuestion(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {error && (
          <p className="os-ai-error" role="alert">
            {error}
          </p>
        )}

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
            maxLength={280}
            placeholder="Ask about Azwar's projects, FIUU work, skills…"
            aria-label="Ask Azwar's portfolio assistant"
            disabled={loading}
            onChange={(event) => setInput(event.target.value)}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            aria-label="Send question"
          >
            <Send size={14} aria-hidden="true" />
          </button>
        </form>
      </div>
    </dialog>
  );
}
