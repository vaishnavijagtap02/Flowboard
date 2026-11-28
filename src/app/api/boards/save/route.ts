// POST /api/boards/save — Save board state with revision versioning.

import { z } from "zod";
import { saveBoardState } from "@/lib/storage";
import { resolveRequestAuth } from "@/lib/authServer";
import { ServerTiming } from "@/lib/serverTiming";

const SaveBoardSchema = z.object({
  boardId: z.string().min(1).max(128),
  name: z.string().max(200).optional(),
  canvasData: z.any(),
  chatData: z.any().optional(),
  summary: z.string().max(500).optional(),
});

export async function POST(req: Request) {
  const timing = new ServerTiming();
  try {
    const auth = await resolveRequestAuth(req);
    if (auth.isSupabaseMode && (!auth.authenticated || !auth.userId)) {
      return Response.json(
        { success: false, error: "Authentication required", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }

    timing.start("validation");
    const raw = await req.json();
    const parsed = SaveBoardSchema.safeParse(raw);

    if (!parsed.success) {
      return Response.json(
        {
          success: false,
          error: "Validation error",
          code: "VALIDATION_ERROR",
          details: parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
        },
        { status: 400 }
      );
    }
    if (parsed.data.canvasData === undefined || parsed.data.canvasData === null) {
      return Response.json(
        {
          success: false,
          error: "Validation error: canvasData is required",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }
    timing.stop("validation", "Zod schema parsing");

    timing.start("storage_write");
    const result = await saveBoardState({
      ...parsed.data,
      userId: auth.userId,
      accessToken: auth.accessToken,
    });
    timing.stop("storage_write", "Persist board revision snapshot");

    if (result.forbidden) {
      return Response.json(
        { success: false, error: result.message || "Forbidden", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (!result.success) {
      return Response.json(
        { success: false, error: result.message || "Failed to save board", code: "STORAGE_ERROR" },
        { status: 500 }
      );
    }

    const headers = new Headers({ "Content-Type": "application/json" });
    timing.applyToHeaders(headers);

    return new Response(JSON.stringify(result), { status: 200, headers });
  } catch (error) {
    console.error("Save Board API Error:", error);
    return Response.json(
      { success: false, error: "Internal server error while saving board", code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}
