import type { BaseMessage, AIMessageChunk } from "@langchain/core/messages";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { toolDefinitions } from "./tools";

/** The slice of a LangChain chat model the agent needs. Tests pass scripted fakes. */
export interface StreamingModel {
  stream(messages: BaseMessage[], options?: { signal?: AbortSignal }): Promise<AsyncIterable<AIMessageChunk>>;
}

export interface AgentModels {
  /** The model with the analyst tools bound. */
  withTools: StreamingModel;
  /** The same model without tools, for forced final answers, the report retry and suggestions. */
  plain: StreamingModel;
}

export function geminiModelName(): string {
  return process.env.GEMINI_MODEL ?? "gemini-flash-latest";
}

export function createGeminiModels(): AgentModels {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error("GOOGLE_API_KEY is not set. Copy backend/.env.example to backend/.env and add your key.");
  }
  const llm = new ChatGoogleGenerativeAI({
    apiKey,
    model: geminiModelName(),
    temperature: 0.2,
    maxOutputTokens: 4096,
  });
  return { withTools: llm.bindTools(toolDefinitions), plain: llm };
}

/**
 * True for errors from @google/generative-ai's response streams (read failures, aborts). The SDK
 * leaves one of these unhandled whenever a stream fails, even though the agent handles the failure.
 */
export function isOrphanedGeminiError(reason: unknown): boolean {
  return reason instanceof Error && /GoogleGenerativeAI/.test(`${reason.name} ${reason.message}`);
}
