export const MODEL_KINDS = [
  "chat",
  "image-generation",
  "video-generation",
  "speech-to-text",
  "text-to-speech",
  "embedding",
  "moderation",
  "other",
] as const;

export const MODEL_STATUSES = ["active", "deprecated", "retired", "restricted"] as const;

export const MODALITIES = ["text", "image", "audio", "video", "pdf"] as const;
