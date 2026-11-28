// Zod schema for validating the incoming chat request body.

import { z } from "zod";
import { SemanticGraphSchema } from "./semanticEdge";

// BUG-11 fix: Add size limits to message, history, and graph to prevent oversized payloads reaching the LLM
export const ChatRequestSchema = z.object({
  message: z.string().min(1, "Message cannot be empty").max(10_000, "Message too long (max 10,000 chars)"),
  graph: SemanticGraphSchema.refine(
    (g) => g.nodes.length <= 200 && g.edges.length <= 500 && JSON.stringify(g).length <= 250_000,
    "Architecture graph exceeds maximum allowed size (max 200 nodes, 500 edges, 250KB)"
  ),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(10_000),
      })
    )
    .max(20, "Too many history messages (max 20)")
    .default([]),
});
