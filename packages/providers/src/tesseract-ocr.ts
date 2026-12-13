import { createWorker } from "tesseract.js";
import type { OcrProvider, OcrResult, OcrUnreadableRegion } from "./index.js";

/** Local English OCR adapter. The source bytes are passed unchanged to Tesseract. */
export class TesseractOcrProvider implements OcrProvider {
  async extractText(input: {
    image: Uint8Array;
    mimeType: string;
    page: number;
    width: number;
    height: number;
  }): Promise<OcrResult> {
    const worker = await createWorker("eng", 1, { logger: () => undefined });
    try {
      const { data } = await worker.recognize(
        Buffer.from(input.image),
        {},
        { blocks: true },
      );
      const rawWords = (data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) =>
          paragraph.lines.flatMap((line) => line.words),
        ),
      );
      const words = rawWords.map((word, index) => {
        const text = word.text.trim();
        const confidence = Math.max(0, Math.min(1, word.confidence / 100));
        return {
          sourceId: `p${input.page}-w${index + 1}`,
          page: input.page,
          text,
          confidence,
          region: {
            x: word.bbox.x0,
            y: word.bbox.y0,
            width: Math.max(1, word.bbox.x1 - word.bbox.x0),
            height: Math.max(1, word.bbox.y1 - word.bbox.y0),
          },
          unreadable: text.length === 0 || confidence === 0,
        };
      });
      const unreadableRegions: OcrUnreadableRegion[] = words
        .filter((word) => word.unreadable)
        .map((word) => ({
          page: input.page,
          region: word.region,
          reason: "ZERO_CONFIDENCE" as const,
        }));

      if (words.length === 0) {
        unreadableRegions.push({
          page: input.page,
          region: { x: 0, y: 0, width: input.width, height: input.height },
          reason: "NO_TEXT_RECOGNIZED",
        });
      }

      return {
        text: data.text,
        pages: [
          {
            page: input.page,
            text: data.text,
            width: input.width,
            height: input.height,
            words,
            unreadableRegions,
          },
        ],
        provider: "tesseract.js/eng",
      };
    } finally {
      await worker.terminate();
    }
  }
}
