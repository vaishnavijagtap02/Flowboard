// GET /api/boards — List authenticated user's architecture boards.
// DELETE /api/boards?id=... — Delete a board owned by caller.

import { listBoards, deleteBoard } from "@/lib/storage";
import { resolveRequestAuth } from "@/lib/authServer";
import { ServerTiming } from "@/lib/serverTiming";

export async function GET(req?: Request) {
  const timing = new ServerTiming();
  try {
    const auth = await resolveRequestAuth(req);
    if (!auth.authenticated || !auth.userId) {
      return Response.json(
        {
          success: false,
          error: "Authentication required",
          code: "UNAUTHORIZED",
          boards: [],
        },
        { status: 401 }
      );
    }

    timing.start("fetch_boards");
    const result = await listBoards(auth.userId, auth.accessToken);
    timing.stop("fetch_boards", "Query storage boards catalog");

    const headers = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "private, max-age=2, stale-while-revalidate=5",
    });
    timing.applyToHeaders(headers);

    return new Response(
      JSON.stringify({
        success: true,
        ...result,
      }),
      { status: 200, headers }
    );
  } catch (error) {
    console.error("List Boards API Error:", error);
    return Response.json(
      { success: false, error: "Internal server error fetching boards", code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await resolveRequestAuth(req);
    if (auth.isSupabaseMode && (!auth.authenticated || !auth.userId)) {
      return Response.json(
        { success: false, error: "Authentication required", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return Response.json(
        { success: false, error: "Missing board id", code: "BAD_REQUEST" },
        { status: 400 }
      );
    }

    const result = await deleteBoard(id, auth.userId, auth.accessToken);
    if (result.forbidden) {
      return Response.json(
        { success: false, error: "Forbidden", code: "FORBIDDEN" },
        { status: 403 }
      );
    }
    if (!result.success) {
      return Response.json(
        { success: false, error: "Board not found", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return Response.json(result);
  } catch (error) {
    console.error("Delete Board API Error:", error);
    return Response.json(
      { success: false, error: "Internal server error deleting board", code: "INTERNAL_ERROR" },
      { status: 500 }
    );
  }
}
