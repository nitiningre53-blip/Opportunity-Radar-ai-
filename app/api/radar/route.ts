import { NextRequest } from "next/server";
import { runRadarPipeline } from "@/lib/pipeline";
import { TinyFishError } from "@/lib/tinyfish";
import type { RadarRequest, SSEEvent } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

function formatError(err: unknown): string {
  if (err instanceof TinyFishError) {
    return err.friendlyMessage;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("401") || msg.includes("api key") || msg.includes("api_key")) {
      return "Your API key looks wrong";
    }
    if (msg.includes("429") || msg.includes("rate limit") || msg.includes("quota")) {
      return "Too many requests, wait a minute";
    }
    if (msg.includes("402") || msg.includes("free limit")) {
      return "Daily free limit reached";
    }
    if (msg.includes("503") || msg.includes("unavailable") || msg.includes("high demand")) {
      return "Gemini is temporarily busy due to high demand. Please try again in a moment.";
    }
    if (msg.includes("network") || msg.includes("fetch") || msg.includes("enotfound")) {
      return "Couldn't reach TinyFish";
    }
  }
  return "Something went wrong while scanning opportunities. Please try again.";
}

export async function POST(req: NextRequest) {
  let body: RadarRequest;
  try {
    body = (await req.json()) as RadarRequest;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid request body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!body.lookingFor || !body.lookingFor.trim()) {
    return new Response(
      JSON.stringify({ error: "Please tell us what you are looking for." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const hasLlmKey = Boolean(
    process.env.OPENROUTER_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim()
  );
  if (!process.env.TINYFISH_API_KEY?.trim() || !hasLlmKey) {
    return new Response(
      JSON.stringify({ error: "Your API key looks wrong" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: SSEEvent) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
        );
      };

      try {
        await runRadarPipeline(
          {
            lookingFor: body.lookingFor.trim(),
            profile: (body.profile || "").trim(),
            categories: body.categories || [],
          },
          send
        );
      } catch (err) {
        console.error("[Radar API] Pipeline error:", err);
        send({ type: "error", message: formatError(err) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
