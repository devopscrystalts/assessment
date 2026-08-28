import type { ZodType } from 'zod';

/**
 * Provider contracts.
 *
 * Every AI and media capability goes through one of these. Business logic must
 * never import a vendor SDK: switching Bedrock ↔ OpenAI ↔ Deepgram ↔ Vapi is a
 * row in `provider_configs`, not a code change.
 *
 * These interfaces survived a complete stack rewrite (NestJS/Prisma → Express/
 * Sequelize) and a platform realignment without a single edit, which is the
 * evidence that the abstraction sits in the right place.
 */

export type ProviderKind = 'STT' | 'TTS' | 'LLM' | 'VOICE_AGENT' | 'VISION_PROCTOR' | 'STORAGE';

export type UsageUnit =
  | 'TOKENS_IN'
  | 'TOKENS_OUT'
  | 'AUDIO_SECONDS'
  | 'IMAGES'
  | 'CHARACTERS'
  | 'REQUESTS'
  | 'STORAGE_BYTES';

/** Every adapter reports here → `usage_records` → the cost dashboard. */
export interface UsageMeter {
  record(u: { unit: UsageUnit; quantity: number; metadata?: Record<string, unknown> }): void;
}

export interface ProviderContext {
  attemptId?: string;
  batchId?: string;
  /** Never optional: an unmetered provider call is an invisible cost. */
  meter: UsageMeter;
  signal?: AbortSignal;
}

export interface ProviderCapabilities {
  streaming: boolean;
  languages: string[];
  /** e.g. ['ap-south-1'] — drives the India data-residency decision. */
  regions: string[];
  /** e.g. AWS Transcribe's default 25 concurrent streams. */
  maxConcurrency?: number;
}

export interface Provider {
  readonly kind: ProviderKind;
  /** Matches `provider_configs.adapter_key`, e.g. 'aws-transcribe', 'mock'. */
  readonly adapterKey: string;
  readonly capabilities: ProviderCapabilities;
  readonly requiresCredentials: boolean;

  init(config: Record<string, unknown>, secrets: Record<string, unknown>): Promise<void>;
  healthCheck(): Promise<{ ok: boolean; latencyMs?: number; error?: string }>;
  dispose(): Promise<void>;
}

// ─── Speech to text ─────────────────────────────────────────────────────────

export interface TranscriptWord {
  word: string;
  startMs: number;
  endMs: number;
  confidence?: number;
}

export interface TranscriptSegment {
  text: string;
  startMs: number;
  endMs: number;
  isFinal: boolean;
  confidence?: number;
  /** Populated when diarisation is on — this is how a second voice is caught. */
  speakerId?: string;
  words?: TranscriptWord[];
}

export interface SttResult {
  segments: TranscriptSegment[];
  fullText: string;
  durationSec: number;
}

export interface SttProvider extends Provider {
  readonly kind: 'STT';
  transcribeBatch(
    input: {
      audio: Buffer | string; // buffer, or an S3 key
      mimeType: string;
      language?: string;
      diarize?: boolean;
    },
    ctx: ProviderContext,
  ): Promise<SttResult>;

  /** Optional real-time path. Absent on adapters that only do batch. */
  openStream?(
    opts: { language?: string; interimResults?: boolean; sampleRate?: number },
    ctx: ProviderContext,
  ): Promise<SttStream>;
}

export interface SttStream {
  push(chunk: Uint8Array): void;
  onSegment(cb: (s: TranscriptSegment) => void): void;
  onError(cb: (e: Error) => void): void;
  close(): Promise<void>;
}

// ─── Text to speech ─────────────────────────────────────────────────────────

export interface TtsProvider extends Provider {
  readonly kind: 'TTS';
  synthesize(
    input: {
      text: string;
      voiceId?: string;
      language?: string;
      speed?: number;
      format?: 'mp3' | 'wav' | 'opus';
    },
    ctx: ProviderContext,
  ): Promise<{ audio: Buffer; mimeType: string; durationSec: number }>;

  listVoices(): Promise<{ id: string; name: string; language: string; gender?: string }[]>;
}

// ─── LLM ────────────────────────────────────────────────────────────────────

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider extends Provider {
  readonly kind: 'LLM';
  complete(
    input: {
      system?: string;
      messages: ChatMessage[];
      temperature?: number;
      maxTokens?: number;
      model?: string;
    },
    ctx: ProviderContext,
  ): Promise<{ text: string; usage: TokenUsage; finishReason: string }>;

  /**
   * Schema-constrained output. ALL grading and question generation goes through
   * this rather than `complete` — parsing free text for a score is how you get
   * a silent mis-grade that nobody notices for weeks.
   */
  completeStructured<T>(
    input: {
      system?: string;
      messages: ChatMessage[];
      schema: ZodType<T>;
      model?: string;
      /**
       * Bounded on purpose. AI.md §6: this is the only ceiling on what a single
       * request can cost, and a structured call that drafts twenty questions is
       * exactly the one that runs away without it.
       */
      maxTokens?: number;
    },
    ctx: ProviderContext,
  ): Promise<{ data: T; usage: TokenUsage }>;
}

// ─── Voice agent ────────────────────────────────────────────────────────────

export interface OralScriptQuestion {
  questionId: string;
  prompt: string;
  followUpPolicy?: 'none' | 'probe_shallow' | 'probe_deep';
  maxDurationSec?: number;
}

export interface OralScript {
  intro?: string;
  questions: OralScriptQuestion[];
  outro?: string;
}

export interface DeliveryMetrics {
  fluency: number;
  wordsPerMinute: number;
  confidence: number;
  pauseCount: number;
  fillerWordCount: number;
  hesitationRatio: number;
  tone?: string;
}

export interface OralTurnRecord {
  turnIndex: number;
  speaker: 'AGENT' | 'CANDIDATE';
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
  audioKey?: string;
}

/**
 * How the browser reaches the session. A discriminated union so the frontend
 * picks a matching transport, and so a turn-based v1 can be replaced by a
 * streaming provider later with no interface change.
 */
export type VoiceAgentJoinInfo =
  | {
      transport: 'turn-based';
      sessionId: string;
      firstPrompt: { text: string; audioUrl: string };
    }
  | { transport: 'websocket'; url: string; protocol: string }
  | { transport: 'livekit'; url: string; token: string; roomName: string }
  | { transport: 'vapi'; publicKey: string; assistantId: string; callId: string };

export interface VoiceAgentSession {
  sessionId: string;
  joinInfo: VoiceAgentJoinInfo;
  expiresAt: Date;
}

export type VoiceAgentEvent =
  | { type: 'agent.speaking'; text: string; turnIndex: number }
  | { type: 'candidate.transcript'; segment: TranscriptSegment; turnIndex: number }
  | { type: 'turn.completed'; turnIndex: number; questionId?: string }
  | { type: 'session.ended'; reason: 'completed' | 'timeout' | 'error' | 'aborted' }
  | { type: 'error'; error: string };

export interface VoiceAgentResult {
  transcript: OralTurnRecord[];
  audioRecordingKey?: string;
  durationSec: number;
  /**
   * Null when the adapter cannot compute these. The caller then derives them
   * from word-level STT timings, so every provider yields delivery metrics
   * whether or not it measures them itself.
   */
  deliveryMetrics: DeliveryMetrics | null;
  usage: TokenUsage & { audioSeconds: number };
}

export interface VoiceAgentProvider extends Provider {
  readonly kind: 'VOICE_AGENT';
  startSession(
    input: {
      attemptId: string;
      script: OralScript;
      voice: { voiceId?: string; language?: string };
      /** Sub-provider hints. Adapters that orchestrate internally may ignore. */
      pipeline?: { sttAdapter?: string; ttsAdapter?: string; llmAdapter?: string };
      maxDurationSec: number;
    },
    ctx: ProviderContext,
  ): Promise<VoiceAgentSession>;

  /** Turn-based drive loop. Streaming adapters emit via `onEvent` instead. */
  submitTurn?(
    sessionId: string,
    input: { audio: Buffer | string; turnIndex: number },
    ctx: ProviderContext,
  ): Promise<{ transcript: TranscriptSegment[]; nextPrompt?: { text: string; audio: Buffer } }>;

  endSession(sessionId: string, ctx: ProviderContext): Promise<VoiceAgentResult>;
  onEvent(sessionId: string, cb: (e: VoiceAgentEvent) => void): void;
}

// ─── Vision proctoring ──────────────────────────────────────────────────────

export type FrameCheck = 'FACE_COUNT' | 'IDENTITY' | 'HEAD_POSE' | 'GAZE' | 'LIVENESS';

export interface FrameAnalysis {
  faceCount: number;
  identity?: { similarity: number; matched: boolean; threshold: number };
  headPose?: { yaw: number; pitch: number; roll: number };
  gaze?: { x: number; y: number; isLookingAtScreen: boolean };
  liveness?: { score: number; isLive: boolean };
  processingMs: number;
}

export interface VisionProctorProvider extends Provider {
  readonly kind: 'VISION_PROCTOR';
  enrollFace(
    input: { userId: string; image: Buffer },
    ctx: ProviderContext,
  ): Promise<{
    /** Null for providers that keep the template server-side (e.g. Rekognition). */
    embedding: number[] | null;
    quality: number;
    modelVersion: string;
    externalRef?: string;
  }>;

  analyzeFrame(
    input: {
      image: Buffer;
      referenceImageKey?: string;
      referenceEmbedding?: number[];
      referenceExternalRef?: string;
      checks: FrameCheck[];
    },
    ctx: ProviderContext,
  ): Promise<FrameAnalysis>;

  analyzeAudioWindow?(
    input: { audio: Buffer; sampleRate: number },
    ctx: ProviderContext,
  ): Promise<{
    speakerCount: number;
    decibels: number;
    backgroundNoiseLevel: number;
    secondVoiceDetected: boolean;
  }>;
}

// ─── Storage ────────────────────────────────────────────────────────────────

export interface StorageProvider extends Provider {
  readonly kind: 'STORAGE';
  getUploadUrl(key: string, o?: { contentType?: string; expiresSec?: number }): Promise<string>;
  getDownloadUrl(key: string, o?: { expiresSec?: number }): Promise<string>;

  /** Multipart: the browser uploads MediaRecorder chunks directly to storage. */
  createMultipartUpload(key: string, o?: { contentType?: string }): Promise<{ uploadId: string }>;
  getPartUploadUrl(key: string, uploadId: string, partNumber: number): Promise<string>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<{ key: string; etag: string }>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;

  put(
    key: string,
    body: Buffer,
    o?: { contentType?: string; encryption?: 'SSE-S3' | 'SSE-KMS' | 'none' },
  ): Promise<{ key: string; etag: string }>;
  get(key: string): Promise<Buffer>;
  head(key: string): Promise<{ sizeBytes: number; contentType?: string } | null>;
  delete(key: string): Promise<void>;
}

/** Map a kind to its interface, for the typed registry. */
export interface ProviderByKind {
  STT: SttProvider;
  TTS: TtsProvider;
  LLM: LlmProvider;
  VOICE_AGENT: VoiceAgentProvider;
  VISION_PROCTOR: VisionProctorProvider;
  STORAGE: StorageProvider;
}
