import mongoose, { Schema } from 'mongoose';

const CALL_TTL_DAYS = 30;

const turnSchema = new Schema({ index: Number, speaker: { type: String, enum: ['agent', 'customer'] }, text: String, atMs: Number, interrupted: Boolean }, { _id: false });

const metricSchema = new Schema({ turnIndex: Number, endOfTurnMs: Number, llmMs: Number, ttsMs: Number, totalMs: Number, speculative: Boolean }, { _id: false });

const callSchema = new Schema(
  {
    callId: { type: String, required: true, unique: true },
    /** Random per-browser id; lets a visitor list only their own calls. */
    sessionId: { type: String, required: true, index: true },
    /** Salted hash of the visitor IP, used only for rate limits. */
    ipHash: { type: String, required: true, index: true },
    roomName: { type: String, required: true },
    status: { type: String, enum: ['created', 'live', 'analyzing', 'complete', 'failed'], default: 'created' },
    promptVersion: { type: Number, required: true },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    durationSec: { type: Number, default: null },
    endReason: { type: String, default: null },
    greetingAtMs: { type: Number, default: null },
    turns: { type: [turnSchema], default: [] },
    metrics: { type: [metricSchema], default: [] },
    scorecard: { type: Schema.Types.Mixed, default: null },
    learning: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: () => new Date(), expires: CALL_TTL_DAYS * 24 * 3600 },
  },
  { versionKey: false, minimize: false },
);
callSchema.index({ createdAt: -1 });
callSchema.index({ promptVersion: 1, status: 1 });

const guidelineSchema = new Schema({ id: String, text: String, addedInVersion: Number, rationale: String }, { _id: false });

const promptVersionSchema = new Schema(
  {
    version: { type: Number, required: true, unique: true },
    parentVersion: { type: Number, default: null },
    kind: { type: String, enum: ['seed', 'learned', 'rollback'], required: true },
    summary: { type: String, required: true },
    guidelines: { type: [guidelineSchema], default: [] },
    change: { type: Schema.Types.Mixed, default: null },
    triggeredByCallId: { type: String, default: null },
    scoreBefore: { type: Number, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false, minimize: false },
);

export const CallModel = mongoose.model('Call', callSchema);
export const PromptVersionModel = mongoose.model('PromptVersion', promptVersionSchema);
