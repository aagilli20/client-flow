import { NextResponse } from "next/server";
import { handleSuggest } from "@/lib/ai/handler";
import { getHandlerDeps } from "@/lib/ai/server";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BODY_BYTES = 20_000;

export async function POST(req: Request) {
    const length = Number(req.headers.get("content-length") ?? "0");
    if (length > MAX_BODY_BYTES) {
        return NextResponse.json({ error: "invalid_request", message: "La solicitud es demasiado grande." }, { status: 413 });
    }

    let body: unknown = null;
    try {
        body = await req.json();
    } catch {
        // cuerpo vacío o no JSON: el handler responde 400
    }

    try {
        const res = await handleSuggest({ authorization: req.headers.get("authorization"), body }, getHandlerDeps());
        return NextResponse.json(res.body, { status: res.status, headers: { "Cache-Control": "no-store", ...res.headers } });
    } catch (e) {
        // Red de seguridad: ante cualquier falla inesperada la app recibe JSON, no una página de error.
        console.error("ai.route", e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : String(e));
        return NextResponse.json({ error: "internal", message: "Ocurrió un error inesperado. Intentá de nuevo." }, { status: 500 });
    }
}
