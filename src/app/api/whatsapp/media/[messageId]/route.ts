import { requireProfile } from "@/lib/auth/current-profile";
import { waUser, whatsappSecrets } from "@/lib/whatsapp/db";
import { openMedia, WhatsappError } from "@/lib/whatsapp/graph";

// A photo, voice note or file from a chat, fetched from WhatsApp for someone
// who may read that chat.

export const runtime = "nodejs";
export const maxDuration = 60;

// Types safe to show in the browser. Anything else is downloaded, so a file a
// stranger sent can never run as a page on this site.
const INLINE = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|3gpp))$/;

export async function GET(_req: Request, { params }: { params: Promise<{ messageId: string }> }) {
  await requireProfile();
  const { messageId } = await params;
  const supabase = await waUser();
  const { data } = await supabase
    .from("whatsapp_messages")
    .select("media_id, media_mime, media_name, whatsapp_numbers(connection_id)")
    .eq("id", messageId)
    .maybeSingle();
  const row = data as unknown as {
    media_id: string | null;
    media_mime: string | null;
    media_name: string | null;
    whatsapp_numbers: { connection_id: string } | null;
  } | null;
  if (!row?.media_id || !row.whatsapp_numbers) return new Response("Not found", { status: 404 });

  const secrets = await whatsappSecrets(row.whatsapp_numbers.connection_id);
  if (!secrets) return new Response("This WhatsApp number is not connected.", { status: 409 });

  try {
    const file = await openMedia(secrets.token, row.media_id);
    const mime = (row.media_mime ?? "").split(";")[0].trim().toLowerCase();
    const inline = INLINE.test(mime);
    const name = encodeURIComponent(row.media_name ?? "whatsapp-file");
    return new Response(file.body, {
      headers: {
        "Content-Type": inline ? mime : "application/octet-stream",
        "Content-Disposition": inline ? "inline" : `attachment; filename*=UTF-8''${name}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (e) {
    return new Response(e instanceof WhatsappError ? e.message : "The file could not be loaded.", { status: 502 });
  }
}
