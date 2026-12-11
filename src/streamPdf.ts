import { decorOverlays } from "./decor";
import {
  disposeCanvas,
  encodeImagePageToJpeg,
  resolveExportQuality,
  yieldToUi,
  type ImageQualityPreset,
} from "./imageEngine";
import { pageDims, state } from "./state";
import type { PageItem } from "./types";

const encoder = new TextEncoder();

function fmtNum(value: number) {
  const safe = Number.isFinite(value) ? value : 0;
  return Number(safe.toFixed(2)).toString();
}

function pdfAsciiString(text: string) {
  return text
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/([\\()])/g, "\\$1")
    .slice(0, 120);
}

/**
 * Trình ghi PDF 1.4 streaming theo từng Blob JPEG:
 * - Không bao giờ giữ nhiều ảnh giải mã hay gộp toàn bộ PDF vào 1 Uint8Array khổng lồ trên RAM.
 * - Mỗi ảnh sau khi nén xong được đẩy thẳng dưới dạng Blob vào danh sách phần ghép `new Blob(parts)`.
 * - Chạy ổn định trên iPhone / Safari kể cả với 100 - 1.000+ ảnh.
 */
export class StreamingPdfBuilder {
  private parts: BlobPart[] = [];
  private offset = 0;
  /** offsets[id] = vị trí byte của object `id` (1-based; index 0 là entry rỗng). */
  private offsets: number[] = [0, 0, 0];
  private pageObjIds: number[] = [];
  private title: string;

  constructor(title = "Support PDF") {
    this.title = title;
    // Header PDF 1.4 kèm 4 byte nhị phân theo chuẩn
    const header = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a,
      0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
    ]);
    this.pushBytes(header);
  }

  private allocId() {
    const id = this.offsets.length;
    this.offsets.push(0);
    return id;
  }

  private pushBytes(bytes: Uint8Array) {
    this.parts.push(bytes as BlobPart);
    this.offset += bytes.byteLength;
  }

  private pushText(text: string) {
    const encoded = encoder.encode(text);
    this.parts.push(encoded as BlobPart);
    this.offset += encoded.byteLength;
  }

  private pushBlob(blob: Blob) {
    this.parts.push(blob);
    this.offset += blob.size;
  }

  addJpegPage(jpegBlob: Blob, widthPx: number, heightPx: number, pageW: number, pageH: number) {
    const imgId = this.allocId();
    this.offsets[imgId] = this.offset;
    this.pushText(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.round(widthPx)} /Height ${Math.round(heightPx)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBlob.size} >>\nstream\n`,
    );
    this.pushBlob(jpegBlob);
    this.pushText("\nendstream\nendobj\n");

    const wStr = fmtNum(pageW);
    const hStr = fmtNum(pageH);
    const streamBody = `q\n${wStr} 0 0 ${hStr} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentId = this.allocId();
    this.offsets[contentId] = this.offset;
    this.pushText(
      `${contentId} 0 obj\n<< /Length ${encoder.encode(streamBody).byteLength} >>\nstream\n${streamBody}endstream\nendobj\n`,
    );

    const pageId = this.allocId();
    this.offsets[pageId] = this.offset;
    this.pushText(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wStr} ${hStr}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    this.pageObjIds.push(pageId);
  }

  addBlankPage(pageW: number, pageH: number) {
    const wStr = fmtNum(pageW);
    const hStr = fmtNum(pageH);
    const pageId = this.allocId();
    this.offsets[pageId] = this.offset;
    this.pushText(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wStr} ${hStr}] >>\nendobj\n`,
    );
    this.pageObjIds.push(pageId);
  }

  finalize(): Blob {
    // Object 1: Catalog
    this.offsets[1] = this.offset;
    this.pushText("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // Object 2: Pages tree
    this.offsets[2] = this.offset;
    const kids = this.pageObjIds.map((id) => `${id} 0 R`).join(" ");
    this.pushText(
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${this.pageObjIds.length} >>\nendobj\n`,
    );

    // Info dictionary
    const infoId = this.allocId();
    this.offsets[infoId] = this.offset;
    const safeTitle = pdfAsciiString(this.title || "Support PDF");
    this.pushText(
      `${infoId} 0 obj\n<< /Title (${safeTitle}) /Creator (Support PDF) /Producer (Support PDF) >>\nendobj\n`,
    );

    // XRef table (mỗi dòng entry đúng 20 byte theo chuẩn PDF)
    const xrefOffset = this.offset;
    const totalObjs = this.offsets.length;
    const xrefLines: string[] = [
      "xref\n",
      `0 ${totalObjs}\n`,
      "0000000000 65535 f \n",
    ];
    for (let id = 1; id < totalObjs; id += 1) {
      xrefLines.push(`${String(this.offsets[id]).padStart(10, "0")} 00000 n \n`);
    }
    this.pushText(xrefLines.join(""));

    this.pushText(
      `trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    );

    const blob = new Blob(this.parts, { type: "application/pdf" });
    this.parts = [];
    return blob;
  }
}

/** Xuất danh sách trang ảnh / trang trắng sang PDF bằng luồng tiết kiệm RAM tối đa. */
export async function buildStreamingImagePdf(
  pages: PageItem[],
  options: {
    title?: string;
    imageQuality?: ImageQualityPreset;
    onProgress?: (current: number, total: number) => void;
  } = {},
): Promise<Blob> {
  const builder = new StreamingPdfBuilder(options.title ?? state.fileName);
  const quality = resolveExportQuality(options.imageQuality ?? "auto", pages.length);
  const workCanvas = document.createElement("canvas");
  disposeCanvas(workCanvas);

  try {
    for (let index = 0; index < pages.length; index += 1) {
      const page = pages[index];
      const dims = pageDims(page);
      const drawable = [...page.overlays, ...decorOverlays(page, index, pages.length)];

      if (!page.imageSourceId && !drawable.length) {
        builder.addBlankPage(dims.w, dims.h);
      } else {
        const { blob, widthPx, heightPx } = await encodeImagePageToJpeg(page, drawable, workCanvas, quality);
        builder.addJpegPage(blob, widthPx, heightPx, dims.w, dims.h);
      }

      // Nhả vòng lặp sự kiện định kỳ để cập nhật thanh tiến trình & cho GC của iOS dọn RAM
      if (index % 3 === 0 || index === pages.length - 1) {
        options.onProgress?.(index + 1, pages.length);
        await yieldToUi();
      }
    }

    return builder.finalize();
  } finally {
    disposeCanvas(workCanvas);
  }
}
