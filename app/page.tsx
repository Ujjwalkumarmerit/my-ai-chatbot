/* eslint-disable @next/next/no-img-element */
"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { translations, type Language } from "@/lib/translations";

type AttachmentKind = "image" | "file" | "video";

type VideoFrame = {
  timestamp: number;
  dataUrl: string;
};

type Attachment = {
  id: string;
  kind: AttachmentKind;
  name: string;
  type: string;
  size: number;
  dataUrl?: string;
  text?: string;
  duration?: number;
  frames?: VideoFrame[];
};

type Message = {
  id: string;
  role: "ai" | "user";
  text: string;
  attachments: Attachment[];
  createdAt: number;
};

type ChatSession = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
};

const SESSIONS_STORAGE_KEY = "my-app-chat-sessions";
const ACTIVE_SESSION_STORAGE_KEY = "my-app-active-chat-session";
const LEGACY_STORAGE_KEY = "my-app-chat-history";
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_CHARS = 60_000;
const MAX_VIDEO_FRAMES = 6;
const LANGUAGE_STORAGE_KEY = "my-app-language";
const DEFAULT_LANGUAGE: Language = "en";

const PLACEHOLDER_SESSION: ChatSession = {
  id: "initial",
  title: "New chat",
  createdAt: 0,
  updatedAt: 0,
  messages: [
    {
      id: "welcome",
      role: "ai",
      text: translations.en.welcome,
      attachments: [],
      createdAt: 0,
    },
  ],
};

const LANGUAGES: Array<{ code: Language; label: string; shortLabel: string }> = [
  { code: "en", label: "English", shortLabel: "EN" },
  { code: "hi", label: "हिंदी", shortLabel: "HI" },
  { code: "es", label: "Español", shortLabel: "ES" },
  { code: "fr", label: "Français", shortLabel: "FR" },
  { code: "ar", label: "العربية", shortLabel: "AR" },
];

const TEXT_EXTENSIONS = [
  ".astro",
  ".bat",
  ".c",
  ".cc",
  ".cfg",
  ".conf",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".env",
  ".go",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".jsx",
  ".json",
  ".kt",
  ".log",
  ".lua",
  ".md",
  ".php",
  ".ps1",
  ".py",
  ".rb",
  ".rs",
  ".scss",
  ".sh",
  ".sql",
  ".svelte",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".vue",
  ".xml",
  ".yaml",
  ".yml",
];

const TEXT_FILENAMES = ["dockerfile", "makefile", "readme", "license"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLanguage(value: unknown): value is Language {
  return (
    typeof value === "string" && Object.hasOwn(translations, value)
  );
}

function createId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function createWelcomeMessage(
  createdAt = Date.now(),
  language: Language = DEFAULT_LANGUAGE,
): Message {
  return {
    id: createId(),
    role: "ai",
    text: translations[language].welcome,
    attachments: [],
    createdAt,
  };
}

function createSession(language: Language = DEFAULT_LANGUAGE): ChatSession {
  const time = Date.now();

  return {
    id: createId(),
    title: "New chat",
    messages: [createWelcomeMessage(time, language)],
    createdAt: time,
    updatedAt: time,
  };
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(seconds: number) {
  if (!Number.isFinite(seconds)) return "0:00";

  const safeSeconds = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;

  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatSessionDate(timestamp: number) {
  if (!timestamp) return "Just now";

  return new Date(timestamp).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function isTextFile(file: File) {
  const lowerName = file.name.toLowerCase();

  return (
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    TEXT_EXTENSIONS.some((extension) => lowerName.endsWith(extension)) ||
    TEXT_FILENAMES.includes(lowerName)
  );
}

function isPdfFile(file: File) {
  return (
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
  );
}

function isVideoFile(file: File) {
  const lowerName = file.name.toLowerCase();

  return (
    file.type.startsWith("video/") ||
    [".mp4", ".mpeg", ".mov", ".webm", ".m4v"].some((extension) =>
      lowerName.endsWith(extension),
    )
  );
}

function inferFileType(file: File) {
  if (file.type) return file.type;

  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith(".pdf")) return "application/pdf";
  if (lowerName.endsWith(".png")) return "image/png";
  if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lowerName.endsWith(".webp")) return "image/webp";
  if (lowerName.endsWith(".gif")) return "image/gif";
  if (lowerName.endsWith(".mp4") || lowerName.endsWith(".m4v")) {
    return "video/mp4";
  }
  if (lowerName.endsWith(".webm")) return "video/webm";
  if (lowerName.endsWith(".mov")) return "video/quicktime";
  if (lowerName.endsWith(".mpeg")) return "video/mpeg";
  if (isTextFile(file)) return "text/plain";

  return "application/octet-stream";
}

function normalizeDataUrlMime(dataUrl: string, type: string) {
  if (!type || dataUrl.startsWith(`data:${type};`)) return dataUrl;

  return dataUrl.replace(/^data:[^;]*;/, `data:${type};`);
}

function isMetadataOnlyAttachment(attachment: Attachment) {
  return (
    attachment.kind === "file" &&
    !attachment.text &&
    attachment.type !== "application/pdf" &&
    !attachment.name.toLowerCase().endsWith(".pdf")
  );
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function readAsText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(0, MAX_TEXT_CHARS));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsText(file);
  });
}

function loadImage(dataUrl: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not prepare image preview."));
    image.src = dataUrl;
  });
}

async function shrinkImageDataUrl(dataUrl: string, maxEdge = 1280) {
  const image = await loadImage(dataUrl);
  const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));

  if (scale >= 1) return dataUrl;

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d");

  if (!context) return dataUrl;

  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  return canvas.toDataURL("image/jpeg", 0.82);
}

function waitForVideoEvent(video: HTMLVideoElement, eventName: string) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.removeEventListener(eventName, onEvent);
      video.removeEventListener("error", onError);
    };
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("The browser could not read this video."));
    };

    video.addEventListener(eventName, onEvent, { once: true });
    video.addEventListener("error", onError, { once: true });
  });
}

function getVideoSampleTimes(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  if (duration < 3) return [duration / 2];

  const frameCount = Math.min(
    MAX_VIDEO_FRAMES,
    Math.max(3, Math.ceil(duration / 15)),
  );

  return Array.from(
    { length: frameCount },
    (_, index) => duration * ((index + 0.5) / frameCount),
  );
}

function captureVideoFrame(video: HTMLVideoElement, timestamp: number) {
  const maxWidth = 768;
  const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("Could not extract a video frame.");
  }

  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  return {
    timestamp,
    dataUrl: canvas.toDataURL("image/jpeg", 0.76),
  };
}

async function extractVideoFrames(file: File) {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");

  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.src = objectUrl;

  try {
    await waitForVideoEvent(video, "loadedmetadata");

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const frames: VideoFrame[] = [];

    for (const timestamp of getVideoSampleTimes(duration)) {
      const safeTimestamp = Math.min(
        Math.max(0, timestamp),
        Math.max(0, duration - 0.05),
      );

      video.currentTime = safeTimestamp;
      await waitForVideoEvent(video, "seeked");
      frames.push(captureVideoFrame(video, safeTimestamp));
    }

    return { duration, frames };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function normalizeStoredFrames(value: unknown): VideoFrame[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((frame): VideoFrame[] => {
    if (!isRecord(frame)) return [];
    if (typeof frame.dataUrl !== "string") return [];

    return [
      {
        timestamp: typeof frame.timestamp === "number" ? frame.timestamp : 0,
        dataUrl: frame.dataUrl,
      },
    ];
  });
}

function normalizeStoredAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((attachment): Attachment[] => {
    if (!isRecord(attachment)) return [];

    const kind =
      attachment.kind === "image" || attachment.kind === "video"
        ? attachment.kind
        : "file";
    const name = typeof attachment.name === "string" ? attachment.name : "file";
    const type =
      typeof attachment.type === "string"
        ? attachment.type
        : "application/octet-stream";
    const size = typeof attachment.size === "number" ? attachment.size : 0;
    const dataUrl =
      typeof attachment.dataUrl === "string" ? attachment.dataUrl : undefined;
    const text =
      typeof attachment.text === "string"
        ? attachment.text.slice(0, MAX_TEXT_CHARS)
        : undefined;
    const duration =
      typeof attachment.duration === "number" ? attachment.duration : undefined;
    const frames = normalizeStoredFrames(attachment.frames);

    return [
      {
        id: typeof attachment.id === "string" ? attachment.id : createId(),
        kind,
        name,
        type,
        size,
        ...(dataUrl ? { dataUrl } : {}),
        ...(text ? { text } : {}),
        ...(typeof duration === "number" ? { duration } : {}),
        ...(frames.length > 0 ? { frames } : {}),
      },
    ];
  });
}

function normalizeStoredMessages(value: unknown): Message[] {
  if (!Array.isArray(value)) return [createWelcomeMessage()];

  const messages = value.flatMap((message): Message[] => {
    if (!isRecord(message)) return [];
    if (message.role !== "ai" && message.role !== "user") return [];

    const text = typeof message.text === "string" ? message.text : "";
    const legacyImage =
      typeof message.image === "string"
        ? [
            {
              id: createId(),
              kind: "image" as const,
              name: "uploaded image",
              type: "image/*",
              size: 0,
              dataUrl: message.image,
            },
          ]
        : [];

    return [
      {
        id: typeof message.id === "string" ? message.id : createId(),
        role: message.role,
        text,
        attachments: [
          ...normalizeStoredAttachments(message.attachments),
          ...legacyImage,
        ],
        createdAt:
          typeof message.createdAt === "number" ? message.createdAt : Date.now(),
      },
    ];
  });

  return messages.length > 0 ? messages : [createWelcomeMessage()];
}

function normalizeStoredSessions(value: unknown): ChatSession[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((session): ChatSession[] => {
    if (!isRecord(session)) return [];

    const messages = normalizeStoredMessages(session.messages);
    const createdAt =
      typeof session.createdAt === "number" ? session.createdAt : Date.now();
    const updatedAt =
      typeof session.updatedAt === "number" ? session.updatedAt : createdAt;

    return [
      {
        id: typeof session.id === "string" ? session.id : createId(),
        title: typeof session.title === "string" ? session.title : "New chat",
        messages,
        createdAt,
        updatedAt,
      },
    ];
  });
}

function toStorableAttachments(attachments: Attachment[]) {
  return attachments.map((attachment) => ({
    id: attachment.id,
    kind: attachment.kind,
    name: attachment.name,
    type: attachment.type,
    size: attachment.size,
    ...(attachment.kind === "image" && attachment.dataUrl
      ? { dataUrl: attachment.dataUrl }
      : {}),
    ...(attachment.text ? { text: attachment.text } : {}),
    ...(typeof attachment.duration === "number"
      ? { duration: attachment.duration }
      : {}),
    ...(attachment.kind === "video" && attachment.frames?.length
      ? { frames: attachment.frames }
      : {}),
  }));
}

function toStorableSessions(sessions: ChatSession[]) {
  return sessions.map((session) => ({
    ...session,
    messages: session.messages.map((message) => ({
      ...message,
      attachments: toStorableAttachments(message.attachments),
    })),
  }));
}

function toApiAttachment(attachment: Attachment) {
  return {
    kind: attachment.kind,
    name: attachment.name,
    type: attachment.type,
    size: attachment.size,
    ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {}),
    ...(attachment.text ? { text: attachment.text } : {}),
    ...(typeof attachment.duration === "number"
      ? { duration: attachment.duration }
      : {}),
    ...(attachment.frames?.length ? { frames: attachment.frames } : {}),
  };
}

function toApiHistory(messages: Message[]) {
  return messages.slice(-8).map((message) => ({
    role: message.role,
    text: message.text,
    attachments: message.attachments.map(({ kind, name, type, size }) => ({
      kind,
      name,
      type,
      size,
    })),
  }));
}

function buildSessionTitle(message: Message) {
  const title =
    message.text ||
    message.attachments.map((attachment) => attachment.name).join(", ") ||
    "New chat";

  return title.length > 48 ? `${title.slice(0, 45)}...` : title;
}

function getSessionPreview(session: ChatSession) {
  const lastUserMessage = [...session.messages]
    .reverse()
    .find((message) => message.role === "user");

  if (!lastUserMessage) return "No messages yet";
  if (lastUserMessage.text) return lastUserMessage.text;
  if (lastUserMessage.attachments.length > 0) {
    return lastUserMessage.attachments
      .map((attachment) => attachment.name)
      .join(", ");
  }

  return "No preview";
}

async function createAttachment(file: File): Promise<Attachment> {
  const type = inferFileType(file);
  const kind: AttachmentKind = type.startsWith("image/")
    ? "image"
    : isVideoFile(file)
      ? "video"
      : "file";
  const maxBytes = kind === "video" ? MAX_VIDEO_UPLOAD_BYTES : MAX_UPLOAD_BYTES;

  if (file.size > maxBytes) {
    throw new Error(
      `${file.name} is larger than ${formatFileSize(maxBytes)}.`,
    );
  }

  if (kind === "video") {
    const { duration, frames } = await extractVideoFrames(file);

    if (frames.length === 0) {
      throw new Error(`Could not extract visual frames from ${file.name}.`);
    }

    return {
      id: createId(),
      kind,
      name: file.name,
      type,
      size: file.size,
      duration,
      frames,
    };
  }

  const text = kind === "file" && isTextFile(file) ? await readAsText(file) : "";
  const shouldSendDataUrl = kind === "image" || isPdfFile(file);
  const dataUrl = shouldSendDataUrl
    ? normalizeDataUrlMime(await readAsDataUrl(file), type)
    : undefined;
  const optimizedDataUrl =
    kind === "image" && dataUrl ? await shrinkImageDataUrl(dataUrl) : dataUrl;

  return {
    id: createId(),
    kind,
    name: file.name,
    type,
    size: file.size,
    ...(optimizedDataUrl ? { dataUrl: optimizedDataUrl } : {}),
    ...(text ? { text } : {}),
  };
}

export default function Home() {
  const router = useRouter();
  const [sessions, setSessions] = useState<ChatSession[]>([
    PLACEHOLDER_SESSION,
  ]);
  const [activeSessionId, setActiveSessionId] = useState(
    PLACEHOLDER_SESSION.id,
  );
  const [input, setInput] = useState("");
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachment[]>(
    [],
  );
  const [historyReady, setHistoryReady] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [language, setLanguage] = useState<Language>(DEFAULT_LANGUAGE);
  const [showLangMenu, setShowLangMenu] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const activeSession =
    sessions.find((session) => session.id === activeSessionId) ?? sessions[0];
  const messages = activeSession?.messages ?? PLACEHOLDER_SESSION.messages;
  const isSending = loadingSessionId !== null;
  const loading = loadingSessionId === activeSession?.id;
  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );
  const t = translations[language];
  const activeLanguage = LANGUAGES.find((item) => item.code === language);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    const loadLanguage = window.setTimeout(() => {
      const savedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY);

      if (isLanguage(savedLanguage)) {
        setLanguage(savedLanguage);
      }
    }, 0);

    return () => window.clearTimeout(loadLanguage);
  }, []);

  useEffect(() => {
    if (!historyReady) return;

    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);

    const updateWelcome = window.setTimeout(() => {
      setSessions((prev) =>
        prev.map((session) => {
          const hasUserMessages = session.messages.some(
            (message) => message.role === "user",
          );

          if (hasUserMessages) return session;

          return {
            ...session,
            messages: session.messages.map((message, index) =>
              index === 0 && message.role === "ai"
                ? { ...message, text: translations[language].welcome }
                : message,
            ),
          };
        }),
      );
    }, 0);

    return () => window.clearTimeout(updateWelcome);
  }, [historyReady, language]);

  useEffect(() => {
    let isActive = true;

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!isActive) return;

      if (!session) {
        router.push("/login");
        return;
      }

      setAuthReady(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        router.push("/login");
        return;
      }

      setAuthReady(true);
    });

    return () => {
      isActive = false;
      subscription.unsubscribe();
    };
  }, [router]);

  useEffect(() => {
    const loadHistory = window.setTimeout(() => {
      try {
        const savedSessions = localStorage.getItem(SESSIONS_STORAGE_KEY);
        const savedActiveSessionId = localStorage.getItem(
          ACTIVE_SESSION_STORAGE_KEY,
        );

        if (savedSessions) {
          const normalized = normalizeStoredSessions(JSON.parse(savedSessions));

          if (normalized.length > 0) {
            setSessions(normalized);
            setActiveSessionId(
              normalized.some(
                (session) => session.id === savedActiveSessionId,
              )
                ? String(savedActiveSessionId)
                : normalized[0].id,
            );
            setHistoryReady(true);
            return;
          }
        }

        const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);

        if (legacy) {
          const time = Date.now();
          const importedSession: ChatSession = {
            id: createId(),
            title: "Imported chat",
            messages: normalizeStoredMessages(JSON.parse(legacy)),
            createdAt: time,
            updatedAt: time,
          };

          setSessions([importedSession]);
          setActiveSessionId(importedSession.id);
          setHistoryReady(true);
          return;
        }

        const firstSession = createSession();
        setSessions([firstSession]);
        setActiveSessionId(firstSession.id);
      } catch {
        const firstSession = createSession();
        setSessions([firstSession]);
        setActiveSessionId(firstSession.id);
        setNotice("Saved chat history could not be loaded.");
      } finally {
        setHistoryReady(true);
      }
    }, 0);

    return () => window.clearTimeout(loadHistory);
  }, []);

  useEffect(() => {
    if (!historyReady) return;

    try {
      localStorage.setItem(
        SESSIONS_STORAGE_KEY,
        JSON.stringify(toStorableSessions(sessions)),
      );
      localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, activeSessionId);
    } catch {
      window.setTimeout(() => {
        setNotice("History is too large to save locally.");
      }, 0);
    }
  }, [activeSessionId, historyReady, sessions]);

  useEffect(() => {
    scrollToBottom();
  }, [activeSessionId, messages, loading]);

  const startNewChat = () => {
    const session = createSession(language);
    setSessions((prev) => [session, ...prev]);
    setActiveSessionId(session.id);
    setSelectedAttachments([]);
    setInput("");
    setNotice(null);
    setHistoryOpen(false);
  };

  const openSession = (sessionId: string) => {
    setActiveSessionId(sessionId);
    setSelectedAttachments([]);
    setInput("");
    setNotice(null);
    setHistoryOpen(false);
  };

  const deleteSession = (sessionId: string) => {
    const remaining = sessions.filter((session) => session.id !== sessionId);
    const nextSessions =
      remaining.length > 0 ? remaining : [createSession(language)];

    setSessions(nextSessions);

    if (activeSessionId === sessionId) {
      setActiveSessionId(nextSessions[0].id);
    }
  };

  const resetCurrentChat = () => {
    if (!activeSession) return;

    const time = Date.now();
    setSessions((prev) =>
      prev.map((session) =>
        session.id === activeSession.id
          ? {
              ...session,
              title: "New chat",
              messages: [createWelcomeMessage(time, language)],
              updatedAt: time,
            }
          : session,
      ),
    );
    setSelectedAttachments([]);
    setInput("");
    setNotice(null);
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.push("/login");
  };

  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    setNotice(null);

    if (files.length === 0) return;

    const attachments: Attachment[] = [];
    const notices: string[] = [];

    setUploading(true);

    for (const file of files) {
      try {
        if (isVideoFile(file)) {
          notices.push(`Extracting frames from ${file.name}...`);
          setNotice(notices[notices.length - 1]);
        }

        const attachment = await createAttachment(file);
        attachments.push(attachment);

        if (attachment.kind === "video") {
          notices.push(
            `${attachment.name}: extracted ${
              attachment.frames?.length ?? 0
            } frames for visual analysis.`,
          );
        }
      } catch (error) {
        notices.push(
          error instanceof Error ? error.message : "That file could not upload.",
        );
      }
    }

    setSelectedAttachments((prev) => [...prev, ...attachments]);

    if (attachments.some(isMetadataOnlyAttachment)) {
      notices.push(
        "Some files were uploaded as metadata only. For deep analysis, use images, PDFs, videos, or text/code files.",
      );
    }

    setNotice(notices.at(-1) ?? null);
    setUploading(false);
  };

  const removeAttachment = (id: string) => {
    setSelectedAttachments((prev) =>
      prev.filter((attachment) => attachment.id !== id),
    );
  };

  const sendMessage = async () => {
    if (!activeSession) return;

    const messageText = input.trim();

    if (
      isSending ||
      uploading ||
      (!messageText && selectedAttachments.length === 0)
    ) {
      return;
    }

    const createdAt = Date.now();
    const userMessage: Message = {
      id: createId(),
      role: "user",
      text: messageText,
      attachments: selectedAttachments,
      createdAt,
    };
    const sessionId = activeSession.id;
    const previousMessages = activeSession.messages;
    const nextMessages = [...previousMessages, userMessage];
    const nextTitle =
      activeSession.title === "New chat"
        ? buildSessionTitle(userMessage)
        : activeSession.title;

    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              title: nextTitle,
              messages: nextMessages,
              updatedAt: createdAt,
            }
          : session,
      ),
    );
    setInput("");
    setSelectedAttachments([]);
    setLoadingSessionId(sessionId);
    setNotice(null);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: messageText,
          attachments: userMessage.attachments.map(toApiAttachment),
          history: toApiHistory(previousMessages),
          language,
        }),
      });
      const data: unknown = await res.json();
      const reply =
        isRecord(data) && typeof data.reply === "string"
          ? data.reply
          : "I could not read the response.";
      const aiMessage: Message = {
        id: createId(),
        role: "ai",
        text: reply,
        attachments: [],
        createdAt: Date.now(),
      };

      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                messages: [...nextMessages, aiMessage],
                updatedAt: aiMessage.createdAt,
              }
            : session,
        ),
      );
    } catch (error: unknown) {
      const aiMessage: Message = {
        id: createId(),
        role: "ai",
        text:
          error instanceof Error
            ? error.message
            : "Something went wrong while sending.",
        attachments: [],
        createdAt: Date.now(),
      };

      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                messages: [...nextMessages, aiMessage],
                updatedAt: aiMessage.createdAt,
              }
            : session,
        ),
      );
    } finally {
      setLoadingSessionId(null);
    }
  };

  if (!authReady) {
    return (
      <main className="flex h-screen items-center justify-center bg-gradient-to-br from-gray-950 via-gray-900 to-blue-950 text-white">
        <div className="rounded-xl border border-gray-800 bg-gray-900 px-5 py-4 text-sm text-gray-300">
          Checking session...
        </div>
      </main>
    );
  }

  return (
    <main className="relative flex flex-col h-screen bg-gradient-to-br from-gray-950 via-gray-900 to-blue-950 text-white">
      {historyOpen && (
        <div
          className="absolute inset-0 z-20 bg-black/50"
          onClick={() => setHistoryOpen(false)}
        >
          <aside
            className="absolute right-0 top-0 h-full w-full max-w-sm bg-gray-950 border-l border-gray-800 shadow-2xl flex flex-col"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-gray-800">
              <div>
                <h2 className="text-sm font-semibold">Chat history</h2>
                <p className="text-xs text-gray-500">
                  Saved separately on this browser
                </p>
              </div>
              <button
                onClick={startNewChat}
                className="bg-blue-600 hover:bg-blue-500 px-3 py-2 rounded-lg text-xs font-semibold transition-colors"
              >
                New
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {sortedSessions.map((session) => (
                <button
                  key={session.id}
                  onClick={() => openSession(session.id)}
                  className={`w-full text-left rounded-lg border px-3 py-3 transition-colors ${
                    session.id === activeSession?.id
                      ? "border-blue-500 bg-blue-950/50"
                      : "border-gray-800 bg-gray-900/80 hover:bg-gray-800"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {session.title}
                      </p>
                      <p className="mt-1 line-clamp-2 text-xs text-gray-400">
                        {getSessionPreview(session)}
                      </p>
                      <p className="mt-2 text-[11px] text-gray-600">
                        {formatSessionDate(session.updatedAt)}
                      </p>
                    </div>
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(event) => {
                        event.stopPropagation();
                        deleteSession(session.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          event.stopPropagation();
                          deleteSession(session.id);
                        }
                      }}
                      className="text-gray-500 hover:text-red-300 text-xs px-1"
                    >
                      Delete
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}

      <div className="flex items-center justify-between gap-4 px-6 py-4 bg-gray-900/80 backdrop-blur border-b border-gray-700/50">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-blue-600 flex items-center justify-center text-xl shrink-0">
            AI
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-white truncate">
              {activeSession?.title === "New chat"
                ? t.title
                : activeSession?.title ?? t.title}
            </h1>
            <p className="text-xs text-green-400">{t.online}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="relative">
            <button
              onClick={() => setShowLangMenu((prev) => !prev)}
              className="text-xs text-gray-300 hover:text-white bg-gray-800 px-3 py-2 rounded-lg transition-colors"
              title="Language"
            >
              {activeLanguage?.shortLabel ?? "EN"}
            </button>
            {showLangMenu && (
              <div className="absolute right-0 top-10 z-30 min-w-36 overflow-hidden rounded-lg border border-gray-700 bg-gray-900 shadow-xl">
                {LANGUAGES.map((item) => (
                  <button
                    key={item.code}
                    onClick={() => {
                      setLanguage(item.code);
                      setShowLangMenu(false);
                    }}
                    className={`block w-full px-4 py-2 text-left text-sm transition-colors hover:bg-gray-800 ${
                      language === item.code
                        ? "text-blue-300"
                        : "text-gray-300"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            onClick={startNewChat}
            className="text-xs text-white bg-blue-600 hover:bg-blue-500 px-3 py-2 rounded-lg transition-colors"
          >
            New chat
          </button>
          <button
            onClick={() => setHistoryOpen(true)}
            className="text-xs text-gray-300 hover:text-white bg-gray-800 px-3 py-2 rounded-lg transition-colors"
          >
            History
          </button>
          <button
            onClick={resetCurrentChat}
            className="hidden sm:block text-xs text-gray-300 hover:text-white bg-gray-800 px-3 py-2 rounded-lg transition-colors"
          >
            Reset
          </button>
          <button
            onClick={handleSignOut}
            className="hidden sm:block text-xs text-gray-300 hover:text-white bg-gray-800 px-3 py-2 rounded-lg transition-colors"
          >
            {t.signOut}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex gap-3 ${
              msg.role === "user" ? "justify-end" : "justify-start"
            }`}
          >
            {msg.role === "ai" && (
              <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-xs shrink-0 mt-1">
                AI
              </div>
            )}

            <div className="max-w-[78%] space-y-2">
              {msg.attachments.map((attachment) =>
                attachment.kind === "image" && attachment.dataUrl ? (
                  <img
                    key={attachment.id}
                    src={attachment.dataUrl}
                    alt={attachment.name}
                    className="rounded-lg max-h-56 object-cover border border-gray-600"
                  />
                ) : attachment.kind === "video" ? (
                  <div
                    key={attachment.id}
                    className="bg-gray-800/80 border border-gray-700/50 rounded-lg p-2 space-y-2"
                  >
                    <div className="flex gap-2 overflow-x-auto">
                      {(attachment.frames ?? []).slice(0, 4).map((frame) => (
                        <div key={frame.timestamp} className="shrink-0">
                          <img
                            src={frame.dataUrl}
                            alt={`${attachment.name} ${formatTimestamp(
                              frame.timestamp,
                            )}`}
                            className="h-20 w-28 object-cover rounded-md border border-gray-700"
                          />
                          <p className="mt-1 text-[10px] text-gray-500">
                            {formatTimestamp(frame.timestamp)}
                          </p>
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-gray-300">
                      Video: {attachment.name}
                      {typeof attachment.duration === "number"
                        ? ` · ${formatTimestamp(attachment.duration)}`
                        : ""}
                    </p>
                  </div>
                ) : (
                  <div
                    key={attachment.id}
                    className="bg-gray-800/80 border border-gray-700/50 px-3 py-2 rounded-lg text-xs text-gray-200"
                  >
                    File: {attachment.name}
                    <span className="ml-2 text-gray-500">
                      {formatFileSize(attachment.size)}
                    </span>
                  </div>
                ),
              )}
              {msg.text && (
                <div
                  className={`px-4 py-3 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap ${
                    msg.role === "user"
                      ? "bg-blue-600 text-white rounded-tr-sm"
                      : "bg-gray-800/80 text-gray-100 rounded-tl-sm border border-gray-700/50"
                  }`}
                >
                  {msg.text}
                </div>
              )}
            </div>

            {msg.role === "user" && (
              <div className="w-8 h-8 rounded-full bg-gray-600 flex items-center justify-center text-xs shrink-0 mt-1">
                You
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex gap-3 justify-start">
            <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-xs shrink-0">
              AI
            </div>
            <div className="bg-gray-800/80 border border-gray-700/50 px-4 py-3 rounded-2xl rounded-tl-sm">
              <div className="flex gap-1 items-center">
                <div
                  className="w-2 h-2 bg-blue-400 rounded-full animate-bounce"
                  style={{ animationDelay: "0ms" }}
                ></div>
                <div
                  className="w-2 h-2 bg-blue-400 rounded-full animate-bounce"
                  style={{ animationDelay: "150ms" }}
                ></div>
                <div
                  className="w-2 h-2 bg-blue-400 rounded-full animate-bounce"
                  style={{ animationDelay: "300ms" }}
                ></div>
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {selectedAttachments.length > 0 && (
        <div className="px-4 pb-2 flex flex-wrap items-center gap-2">
          {selectedAttachments.map((attachment) => (
            <div
              key={attachment.id}
              className="flex items-center gap-2 bg-gray-800/90 border border-gray-700/50 rounded-lg px-2 py-2"
            >
              {attachment.kind === "image" && attachment.dataUrl ? (
                <img
                  src={attachment.dataUrl}
                  alt={attachment.name}
                  className="h-12 w-12 object-cover rounded-md border border-blue-500"
                />
              ) : attachment.kind === "video" && attachment.frames?.[0] ? (
                <img
                  src={attachment.frames[0].dataUrl}
                  alt={attachment.name}
                  className="h-12 w-16 object-cover rounded-md border border-blue-500"
                />
              ) : (
                <div className="h-12 w-12 rounded-md bg-gray-700 flex items-center justify-center text-xs">
                  File
                </div>
              )}
              <div className="min-w-0 max-w-52">
                <p className="text-xs text-gray-200 truncate">
                  {attachment.name}
                </p>
                <p className="text-[11px] text-gray-500">
                  {attachment.kind === "video"
                    ? `${attachment.frames?.length ?? 0} frames · `
                    : ""}
                  {formatFileSize(attachment.size)}
                </p>
              </div>
              <button
                onClick={() => removeAttachment(attachment.id)}
                className="text-red-400 text-xs hover:text-red-300 px-1"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {notice && (
        <div className="px-4 pb-2 text-xs text-blue-200">{notice}</div>
      )}

      <div className="px-4 py-4 bg-gray-900/80 backdrop-blur border-t border-gray-700/50">
        <div className="flex items-end gap-2 bg-gray-800/80 rounded-2xl border border-gray-700/50 px-4 py-3">
          <button
            onClick={() => imageInputRef.current?.click()}
            disabled={uploading}
            className="text-gray-400 hover:text-blue-400 disabled:opacity-50 transition-colors shrink-0 pb-1"
            title="Upload image"
          >
            Image
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={handleUpload}
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="text-gray-400 hover:text-blue-400 disabled:opacity-50 transition-colors shrink-0 pb-1"
            title="Upload file"
          >
            File
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.txt,.md,.csv,.json,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.cs,.go,.rs,.rb,.php,.sql,.sh,.ps1,.bat,.html,.css,.scss,.xml,.yaml,.yml,.toml,.ini,.env,.log,text/*,application/json,application/pdf"
            multiple
            className="hidden"
            onChange={handleUpload}
          />

          <button
            onClick={() => videoInputRef.current?.click()}
            disabled={uploading}
            className="text-gray-400 hover:text-blue-400 disabled:opacity-50 transition-colors shrink-0 pb-1"
            title="Upload video"
          >
            Video
          </button>
          <input
            ref={videoInputRef}
            type="file"
            accept="video/mp4,video/mpeg,video/quicktime,video/webm,.mp4,.mpeg,.mov,.webm,.m4v"
            multiple
            className="hidden"
            onChange={handleUpload}
          />

          <textarea
            className="flex-1 bg-transparent text-white placeholder-gray-500 outline-none resize-none text-sm max-h-32"
            placeholder={
              uploading ? "Preparing uploads..." : t.placeholder
            }
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
          />

          <button
            onClick={sendMessage}
            disabled={isSending || uploading}
            className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors"
            title="Send"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="w-4 h-4"
            >
              <path d="M3.478 2.405a.75.75 0 00-.926.94l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.405z" />
            </svg>
          </button>
        </div>
        <p className="text-center text-xs text-gray-600 mt-2">
          {t.enterToSend}
        </p>
      </div>
    </main>
  );
}
