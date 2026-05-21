import { NextRequest, NextResponse } from "next/server";

type ChatAttachment = {
  kind: "image" | "file" | "video";
  name: string;
  type: string;
  size: number;
  dataUrl?: string;
  text?: string;
  duration?: number;
  frames?: VideoFrame[];
};

type VideoFrame = {
  timestamp: number;
  dataUrl: string;
};

type ChatRequestBody = {
  message?: unknown;
  attachments?: unknown;
  history?: unknown;
  language?: unknown;
};

type ChatHistoryItem = {
  role: "user" | "ai";
  text: string;
  attachments?: Array<{
    kind: "image" | "file" | "video";
    name: string;
    type: string;
    size: number;
    duration?: number;
    frames?: VideoFrame[];
  }>;
};

type OpenRouterContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } };

type OpenRouterMessage = {
  role: "system" | "user" | "assistant";
  content: string | OpenRouterContentPart[];
};

type OpenRouterResponse = {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
  error?: {
    message?: string;
  };
};

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_REFERER =
  process.env.OPENROUTER_SITE_URL ?? "http://localhost:3000";
const OPENROUTER_TITLE = process.env.OPENROUTER_APP_NAME ?? "My Chatbot";
const OPENROUTER_TEXT_MODEL =
  process.env.OPENROUTER_TEXT_MODEL ?? "openai/gpt-oss-120b:free";
const OPENROUTER_VISION_MODEL =
  process.env.OPENROUTER_VISION_MODEL ?? "nvidia/nemotron-nano-12b-v2-vl:free";
const TEXT_MODEL_FALLBACKS = [
  "openai/gpt-oss-120b:free",
  "baidu/cobuddy:free",
  "nvidia/nemotron-3-super-120b-a12b:free",
  "poolside/laguna-m.1:free",
  "openrouter/free",
];
const VISION_MODEL_FALLBACKS = [
  "nvidia/nemotron-nano-12b-v2-vl:free",
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
];
const MAX_FILE_TEXT_LENGTH = 60_000;
const SYSTEM_PROMPT = [
  "You are a careful file-analysis assistant.",
  "When files are uploaded, prioritize their actual contents over general knowledge.",
  "For text/code/CSV/JSON files, cite filenames and line numbers when useful.",
  "For images, inspect the image content directly and describe visible evidence.",
  "For videos, analyze the sampled frames by timestamp and do not claim to hear audio unless a transcript is provided.",
  "Never invent visual details or use placeholder descriptions; if an image or frame is blank, tiny, unclear, or unreadable, say that directly.",
  "For PDFs, use the parsed document content when available.",
  "If a binary file cannot be read, say that clearly and use only the provided metadata.",
  "Be concise, but include enough detail for the user to trust the analysis.",
].join(" ");

function getLanguageInstruction(language: unknown) {
  switch (language) {
    case "hi":
      return "Reply in Hindi.";
    case "es":
      return "Reply in Spanish.";
    case "fr":
      return "Reply in French.";
    case "ar":
      return "Reply in Arabic.";
    default:
      return "Reply in English.";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((attachment): ChatAttachment[] => {
    if (!isRecord(attachment)) return [];

    const kind =
      attachment.kind === "image" || attachment.kind === "video"
        ? attachment.kind
        : "file";
    const name =
      typeof attachment.name === "string" ? attachment.name : "uploaded-file";
    const type =
      typeof attachment.type === "string"
        ? attachment.type
        : "application/octet-stream";
    const size = typeof attachment.size === "number" ? attachment.size : 0;
    const dataUrl =
      typeof attachment.dataUrl === "string" &&
      attachment.dataUrl.startsWith("data:")
        ? attachment.dataUrl
        : undefined;
    const text =
      typeof attachment.text === "string"
        ? attachment.text.slice(0, MAX_FILE_TEXT_LENGTH)
        : undefined;
    const duration =
      typeof attachment.duration === "number" ? attachment.duration : undefined;
    const frames = Array.isArray(attachment.frames)
      ? attachment.frames.flatMap((frame): VideoFrame[] => {
          if (!isRecord(frame)) return [];
          if (typeof frame.dataUrl !== "string") return [];
          if (!frame.dataUrl.startsWith("data:image/")) return [];

          return [
            {
              timestamp:
                typeof frame.timestamp === "number" ? frame.timestamp : 0,
              dataUrl: frame.dataUrl,
            },
          ];
        })
      : undefined;

    return [{ kind, name, type, size, dataUrl, text, duration, frames }];
  });
}

function normalizeHistory(value: unknown): ChatHistoryItem[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): ChatHistoryItem[] => {
    if (!isRecord(item)) return [];
    if (item.role !== "user" && item.role !== "ai") return [];

    const text = typeof item.text === "string" ? item.text.trim() : "";
    const attachments = normalizeAttachments(item.attachments).map(
      ({ kind, name, type, size, duration, frames }) => ({
        kind,
        name,
        type,
        size,
        duration,
        frames,
      }),
    );

    if (!text && attachments.length === 0) return [];

    return [{ role: item.role, text, attachments }];
  });
}

function formatHistoryItem(item: ChatHistoryItem) {
  const attachmentText =
    item.attachments && item.attachments.length > 0
      ? `\nAttachments: ${item.attachments
          .map((attachment) => attachment.name)
          .join(", ")}`
      : "";

  return `${item.text}${attachmentText}`.trim();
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

function numberLines(text: string) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line, index) => `${String(index + 1).padStart(4, " ")} | ${line}`)
    .join("\n");
}

function isPdf(attachment: ChatAttachment) {
  return (
    attachment.type === "application/pdf" ||
    attachment.dataUrl?.startsWith("data:application/pdf") === true
  );
}

function getAttachmentCapability(attachment: ChatAttachment) {
  if (attachment.kind === "image" && attachment.dataUrl) {
    return "image content attached for vision analysis";
  }

  if (attachment.kind === "video" && attachment.frames?.length) {
    return `${attachment.frames.length} sampled visual frames attached for video analysis`;
  }

  if (attachment.kind === "file" && attachment.text) {
    return "text extracted and included below";
  }

  if (attachment.kind === "file" && isPdf(attachment) && attachment.dataUrl) {
    return "PDF attached for document parsing";
  }

  return "metadata only; content could not be extracted in the browser";
}

function buildAttachmentManifest(attachments: ChatAttachment[]) {
  if (attachments.length === 0) return "No files uploaded.";

  return attachments
    .map(
      (attachment, index) => {
        const durationText =
          attachment.kind === "video" && typeof attachment.duration === "number"
            ? ` | duration ${formatTimestamp(attachment.duration)}`
            : "";

        return `${index + 1}. ${attachment.name} | ${attachment.type || "unknown"} | ${formatFileSize(
          attachment.size,
        )}${durationText} | ${getAttachmentCapability(attachment)}`;
      },
    )
    .join("\n");
}

function hasVisionInput(attachments: ChatAttachment[]) {
  return attachments.some(
    (attachment) =>
      (attachment.kind === "image" && attachment.dataUrl) ||
      (attachment.kind === "video" && attachment.frames?.length),
  );
}

function uniqueModels(models: string[]) {
  return Array.from(new Set(models.filter(Boolean)));
}

function chooseModels(attachments: ChatAttachment[]) {
  if (process.env.OPENROUTER_MODEL) return [process.env.OPENROUTER_MODEL];

  if (hasVisionInput(attachments)) {
    return uniqueModels([OPENROUTER_VISION_MODEL, ...VISION_MODEL_FALLBACKS]);
  }

  return uniqueModels([OPENROUTER_TEXT_MODEL, ...TEXT_MODEL_FALLBACKS]);
}

function extractReply(data: OpenRouterResponse) {
  const content = data.choices?.[0]?.message?.content;

  if (typeof content === "string") return content.trim();

  if (Array.isArray(content)) {
    const text = content
      .flatMap((part) => {
        if (!isRecord(part)) return [];

        return typeof part.text === "string" ? [part.text] : [];
      })
      .join("\n")
      .trim();

    return text || undefined;
  }

  return undefined;
}

function buildUserContent(message: string, attachments: ChatAttachment[]) {
  const extractedFiles = attachments.filter(
    (attachment) => attachment.kind === "file" && attachment.text,
  );
  const metadataOnlyFiles = attachments.filter(
    (attachment) =>
      attachment.kind === "file" && !attachment.text && !isPdf(attachment),
  );
  const videos = attachments.filter(
    (attachment) => attachment.kind === "video" && attachment.frames?.length,
  );
  const textSections = extractedFiles.map(
    (attachment) =>
      [
        `FILE: ${attachment.name}`,
        `TYPE: ${attachment.type || "unknown"}`,
        `SIZE: ${formatFileSize(attachment.size)}`,
        "CONTENT_WITH_LINE_NUMBERS:",
        "```",
        numberLines(attachment.text ?? ""),
        "```",
      ].join("\n"),
  );

  const textParts = [
    "USER_REQUEST:",
    message || "Analyze the uploaded attachment.",
    "",
    "UPLOADED_FILES:",
    buildAttachmentManifest(attachments),
    "",
    "ANALYSIS_REQUIREMENTS:",
    "- Base the answer on the uploaded content whenever possible.",
    "- Mention filenames for every file you discuss.",
    "- For text/code/data files, cite line numbers for specific claims.",
    "- For videos, cite the video filename and frame timestamps for visual claims.",
    "- Videos are sampled visually; audio is not transcribed unless the user provides a transcript.",
    "- If a file is metadata-only, explain that its contents were not readable.",
    ...attachments
      .filter((attachment) => attachment.kind === "image")
      .map((attachment) => `- Inspect image: ${attachment.name}`),
    ...metadataOnlyFiles.map(
      (attachment) =>
        `- Metadata-only file: ${attachment.name}. Ask the user to upload a text, PDF, or image version if deeper analysis is needed.`,
    ),
    ...videos.map(
      (attachment) =>
        `- Video frames for ${attachment.name}: ${(attachment.frames ?? [])
          .map((frame) => formatTimestamp(frame.timestamp))
          .join(", ")}`,
    ),
    ...(textSections.length > 0
      ? ["", "EXTRACTED_FILE_CONTENT:", ...textSections]
      : []),
  ];

  const content: OpenRouterContentPart[] = [
    { type: "text", text: textParts.join("\n\n") },
  ];

  for (const attachment of attachments) {
    if (attachment.kind === "image" && attachment.dataUrl) {
      content.push({ type: "text", text: `IMAGE: ${attachment.name}` });
      content.push({
        type: "image_url",
        image_url: { url: attachment.dataUrl },
      });
    }

    if (attachment.kind === "video" && attachment.frames?.length) {
      for (const frame of attachment.frames) {
        content.push({
          type: "text",
          text: `VIDEO FRAME: ${attachment.name} at ${formatTimestamp(
            frame.timestamp,
          )}`,
        });
        content.push({
          type: "image_url",
          image_url: { url: frame.dataUrl },
        });
      }
    }

    if (
      attachment.kind === "file" &&
      isPdf(attachment) &&
      attachment.dataUrl
    ) {
      content.push({ type: "text", text: `PDF: ${attachment.name}` });
      content.push({
        type: "file",
        file: {
          filename: attachment.name,
          file_data: attachment.dataUrl,
        },
      });
    }
  }

  return content.length === 1 ? textParts.join("\n\n") : content;
}

export async function POST(req: NextRequest) {
  try {
    const apiKey = process.env.OPENROUTER_API_KEY;

    if (!apiKey) {
      return NextResponse.json(
        { reply: "Server is missing OPENROUTER_API_KEY." },
        { status: 500 },
      );
    }

    const body = (await req.json()) as ChatRequestBody;
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const attachments = normalizeAttachments(body.attachments);
    const languageInstruction = getLanguageInstruction(body.language);

    if (!message && attachments.length === 0) {
      return NextResponse.json(
        { reply: "Please send a message or upload a file." },
        { status: 400 },
      );
    }

    const history = normalizeHistory(body.history).slice(-8);
    const modelCandidates = chooseModels(attachments);
    const hasPdf = attachments.some(
      (attachment) => attachment.kind === "file" && isPdf(attachment),
    );
    const messages: OpenRouterMessage[] = [
      {
        role: "system",
        content: `${SYSTEM_PROMPT} ${languageInstruction}`,
      },
      ...history.map((item): OpenRouterMessage => ({
        role: item.role === "ai" ? "assistant" : "user",
        content: formatHistoryItem(item),
      })),
      {
        role: "user",
        content: buildUserContent(message, attachments),
      },
    ];

    let lastError = "OpenRouter did not return a reply.";

    for (const model of modelCandidates) {
      const res = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": OPENROUTER_REFERER,
          "X-Title": OPENROUTER_TITLE,
        },
        body: JSON.stringify({
          model,
          messages,
          ...(hasPdf
            ? {
                plugins: [
                  {
                    id: "file-parser",
                    pdf: { engine: "cloudflare-ai" },
                  },
                ],
              }
            : {}),
        }),
      });

      const data = (await res.json()) as OpenRouterResponse;

      if (!res.ok) {
        lastError =
          data.error?.message ??
          `OpenRouter request failed for ${model} with status ${res.status}.`;

        if ([408, 429, 500, 502, 503, 504].includes(res.status)) {
          continue;
        }

        return NextResponse.json({ reply: lastError }, { status: res.status });
      }

      const reply = extractReply(data);

      if (reply) {
        return NextResponse.json({ reply });
      }

      lastError = `OpenRouter did not return a reply from ${model}.`;
    }

    return NextResponse.json({ reply: lastError }, { status: 502 });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Unexpected server error.";

    return NextResponse.json({ reply: message }, { status: 500 });
  }
}
