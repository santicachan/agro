import { googleAccessToken } from "./google-auth";

export async function processWithDocumentAi(opts: { buffer: Buffer; mime: string; fileName: string }): Promise<string> {
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  const location = process.env.DOCUMENT_AI_LOCATION || "us";
  const processor = process.env.DOCUMENT_AI_PROCESSOR_ID;
  if (!project || !processor) throw new Error("Faltan GOOGLE_CLOUD_PROJECT o DOCUMENT_AI_PROCESSOR_ID");
  const token = await googleAccessToken("https://www.googleapis.com/auth/cloud-platform");
  const name = `projects/${project}/locations/${location}/processors/${processor}`;
  const url = `https://${location}-documentai.googleapis.com/v1/${name}:process`;
  const mime = opts.mime || guessMime(opts.fileName);
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ rawDocument: { content: opts.buffer.toString("base64"), mimeType: mime } }),
  });
  const json = (await res.json()) as { error?: { message?: string }; document?: { text?: string } };
  if (!res.ok) throw new Error(json.error?.message || `Document AI ${res.status}`);
  return json.document?.text ?? "";
}

function guessMime(fileName: string) {
  const n = fileName.toLowerCase();
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
  if (n.endsWith(".webp")) return "image/webp";
  if (n.endsWith(".tif") || n.endsWith(".tiff")) return "image/tiff";
  return "application/pdf";
}
