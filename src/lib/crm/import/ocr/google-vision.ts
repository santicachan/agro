import { googleAccessToken } from "./google-auth";

export async function processWithVision(opts: { buffer: Buffer; mime: string; fileName: string }): Promise<string> {
  if (opts.mime === "application/pdf" || opts.fileName.toLowerCase().endsWith(".pdf")) {
    throw new Error("Vision API no procesa PDF. Usá Document AI (OCR_PROVIDER=google_document_ai) o subí las páginas como PNG/JPG.");
  }
  const key = process.env.GOOGLE_VISION_API_KEY;
  const url = key
    ? `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(key)}`
    : "https://vision.googleapis.com/v1/images:annotate";
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (!key) headers.Authorization = `Bearer ${await googleAccessToken("https://www.googleapis.com/auth/cloud-vision")}`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      requests: [
        {
          image: { content: opts.buffer.toString("base64") },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
        },
      ],
    }),
  });
  const json = (await res.json()) as {
    error?: { message?: string };
    responses?: { fullTextAnnotation?: { text?: string }; error?: { message?: string } }[];
  };
  if (!res.ok) throw new Error(json.error?.message || `Vision API ${res.status}`);
  const r = json.responses?.[0];
  if (r?.error?.message) throw new Error(r.error.message);
  return r?.fullTextAnnotation?.text ?? "";
}
