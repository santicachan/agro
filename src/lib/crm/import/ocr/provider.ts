export type OcrProviderId = "google_document_ai" | "google_vision";

export interface OcrResult {
  configured: boolean;
  provider: OcrProviderId | null;
  text: string;
  message?: string;
}

export function ocrConfig(): { provider: OcrProviderId | null; configured: boolean; message?: string } {
  const raw = (process.env.OCR_PROVIDER ?? "").trim().toLowerCase();
  const provider: OcrProviderId | null =
    raw === "google_document_ai" || raw === "document_ai"
      ? "google_document_ai"
      : raw === "google_vision" || raw === "vision"
        ? "google_vision"
        : raw
          ? null
          : guessProvider();
  if (raw && !provider) {
    return { provider: null, configured: false, message: `OCR_PROVIDER="${raw}" no es válido. Usá google_document_ai o google_vision.` };
  }
  if (provider === "google_document_ai") {
    const ok = Boolean(
      process.env.GOOGLE_CLOUD_PROJECT &&
        process.env.DOCUMENT_AI_PROCESSOR_ID &&
        (process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS),
    );
    return {
      provider,
      configured: ok,
      message: ok
        ? undefined
        : "OCR no configurado. Para Document AI hacen falta GOOGLE_CLOUD_PROJECT, DOCUMENT_AI_PROCESSOR_ID y GOOGLE_APPLICATION_CREDENTIALS_JSON.",
    };
  }
  if (provider === "google_vision") {
    const ok = Boolean(process.env.GOOGLE_VISION_API_KEY || process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON);
    return {
      provider,
      configured: ok,
      message: ok
        ? undefined
        : "OCR no configurado. Para Vision API hace falta GOOGLE_VISION_API_KEY (o GOOGLE_APPLICATION_CREDENTIALS_JSON).",
    };
  }
  return { provider: null, configured: false, message: "OCR no configurado. Podés cargar las filas a mano o subir un Excel/CSV." };
}

function guessProvider(): OcrProviderId | null {
  if (process.env.DOCUMENT_AI_PROCESSOR_ID) return "google_document_ai";
  if (process.env.GOOGLE_VISION_API_KEY) return "google_vision";
  return null;
}

export async function runOcr(opts: { buffer: Buffer; mime: string; fileName: string }): Promise<OcrResult> {
  const cfg = ocrConfig();
  if (!cfg.configured || !cfg.provider) {
    return { configured: false, provider: cfg.provider, text: "", message: cfg.message };
  }
  try {
    if (cfg.provider === "google_document_ai") {
      const { processWithDocumentAi } = await import("./google-document-ai");
      const text = await processWithDocumentAi(opts);
      return { configured: true, provider: cfg.provider, text };
    }
    const { processWithVision } = await import("./google-vision");
    const text = await processWithVision(opts);
    return { configured: true, provider: cfg.provider, text };
  } catch (e) {
    return { configured: true, provider: cfg.provider, text: "", message: `Falló el OCR: ${(e as Error).message}` };
  }
}
