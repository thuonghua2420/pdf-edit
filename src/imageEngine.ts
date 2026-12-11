import { LINE_HEIGHT, getReadyFont, loadFont } from "./fonts";
import { arrowHeadLength, arrowHeadPoints, arrowShaftEnd } from "./overlayRender";
import { pageDims, state } from "./state";
import type { ImagePageSource, Overlay, PageItem } from "./types";
import { clamp } from "./util";

export type ImageQualityPreset = "auto" | "high" | "balanced" | "compact";

export const isMobileRuntime = () =>
  typeof window !== "undefined" && (window.innerWidth <= 768 || window.matchMedia?.("(pointer: coarse)").matches);

/** Giải phóng ngay bộ nhớ GPU của canvas (rất quan trọng trên iOS Safari / WebKit). */
export function disposeCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) {
    return;
  }
  canvas.width = 0;
  canvas.height = 0;
}

export const yieldToUi = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

// ------------------------------------------------ binary image header parser

type ParsedImageHeader = {
  width: number;
  height: number;
  orientation: number;
  jpegRgb8?: boolean;
};

function parseExifOrientation(view: DataView, start: number, end: number): number {
  if (start + 14 > end) {
    return 1;
  }
  // "Exif\0\0"
  if (
    view.getUint8(start) !== 0x45
    || view.getUint8(start + 1) !== 0x78
    || view.getUint8(start + 2) !== 0x69
    || view.getUint8(start + 3) !== 0x66
    || view.getUint8(start + 4) !== 0x00
    || view.getUint8(start + 5) !== 0x00
  ) {
    return 1;
  }
  const tiff = start + 6;
  const endian = view.getUint16(tiff, false);
  const little = endian === 0x4949;
  if (!little && endian !== 0x4d4d) {
    return 1;
  }
  if (view.getUint16(tiff + 2, little) !== 0x002a) {
    return 1;
  }
  const ifdOffset = view.getUint32(tiff + 4, little);
  const ifd = tiff + ifdOffset;
  if (ifd + 2 > end) {
    return 1;
  }
  const entries = view.getUint16(ifd, little);
  for (let i = 0; i < entries; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) {
      break;
    }
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function parseJpegHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let orientation = 1;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) {
      break;
    }
    const marker = bytes[offset];
    offset += 1;

    // Standalone markers
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) break;
      continue;
    }
    if (marker === 0xda) {
      // Start of Scan: hết phần header
      break;
    }
    if (offset + 2 > bytes.length) {
      break;
    }
    const segLen = view.getUint16(offset, false);
    if (segLen < 2) {
      break;
    }
    const segStart = offset + 2;
    const segEnd = Math.min(offset + segLen, bytes.length);

    if (marker === 0xe1 && orientation === 1) {
      orientation = parseExifOrientation(view, segStart, segEnd);
    }

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segStart + 5 < bytes.length) {
      const precision = bytes[segStart];
      const height = view.getUint16(segStart + 1, false);
      const width = view.getUint16(segStart + 3, false);
      const components = bytes[segStart + 5];
      if (width > 0 && height > 0) {
        return { width, height, orientation, jpegRgb8: precision === 8 && components === 3 };
      }
    }

    offset += segLen;
  }

  return null;
}

function parsePngHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (
    bytes.length < 24
    || bytes[0] !== 0x89
    || bytes[1] !== 0x50
    || bytes[2] !== 0x4e
    || bytes[3] !== 0x47
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
}

function parseWebpHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 30) {
    return null;
  }
  // "RIFF" ... "WEBP"
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46
    || bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (chunk === "VP8X" && bytes.length >= 30) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height, orientation: 1 };
  }
  if (chunk === "VP8 " && bytes.length >= 30) {
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
  }
  if (chunk === "VP8L" && bytes.length >= 25) {
    const bits = view.getUint32(21, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height, orientation: 1 };
  }
  return null;
}

function parseGifHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 10 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
}

function parseBmpHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = Math.abs(view.getInt32(18, true));
  const height = Math.abs(view.getInt32(22, true));
  return width > 0 && height > 0 ? { width, height, orientation: 1 } : null;
}

export function parseImageHeaderBytes(bytes: Uint8Array): ParsedImageHeader | null {
  return (
    parseJpegHeader(bytes)
    ?? parsePngHeader(bytes)
    ?? parseWebpHeader(bytes)
    ?? parseGifHeader(bytes)
    ?? parseBmpHeader(bytes)
  );
}

/** Đọc kích thước hiển thị (đã tính EXIF orientation) mà KHÔNG giải mã toàn bộ ảnh vào RAM. */
export async function probeImageDimensions(
  blob: Blob,
): Promise<{ width: number; height: number; orientation: number; jpegRgb8: boolean }> {
  // Đọc thử 64 KB đầu trước; nếu JPEG có EXIF thumbnail lớn, đọc thêm tối đa 256 KB
  for (const sliceSize of [65_536, 262_144]) {
    const head = new Uint8Array(await blob.slice(0, Math.min(blob.size, sliceSize)).arrayBuffer());
    const parsed = parseImageHeaderBytes(head);
    if (parsed) {
      const swapped = parsed.orientation >= 5 && parsed.orientation <= 8;
      return {
        width: swapped ? parsed.height : parsed.width,
        height: swapped ? parsed.width : parsed.height,
        orientation: parsed.orientation,
        jpegRgb8: Boolean(parsed.jpegRgb8),
      };
    }
    if (blob.size <= sliceSize) {
      break;
    }
  }

  // Fallback cho định dạng đặc biệt (HEIC/HEIF/SVG...): giải mã 1 ảnh và đóng ngay lập tức
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      const dims = { width: bitmap.width || 1000, height: bitmap.height || 1414, orientation: 1, jpegRgb8: false };
      bitmap.close();
      return dims;
    } catch {
      /* tiếp tục fallback sang <img> */
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const dims = await new Promise<{ width: number; height: number; orientation: number; jpegRgb8: boolean }>((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve({ width: img.naturalWidth || 1000, height: img.naturalHeight || 1414, orientation: 1, jpegRgb8: false });
      img.onerror = () => reject(new Error("Không đọc được định dạng ảnh này."));
      img.src = url;
    });
    return dims;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Chuyển kích thước pixel của ảnh sang kích thước trang PDF (pt) chuẩn đẹp (~A4). */
export function imagePagePoints(pixelW: number, pixelH: number) {
  const safeW = Math.max(pixelW, 1);
  const safeH = Math.max(pixelH, 1);
  const targetWidth = safeW >= safeH ? 841.89 : 595.28;
  const scale = Math.min(1, targetWidth / safeW);
  const w = Math.max(72, Math.min(safeW * scale, 14_400));
  const h = Math.max(72, Math.min(safeH * scale, 14_400));
  return { baseW: w, baseH: h };
}

// --------------------------------------------------- serialized decode queue

type QueueJob = {
  run: () => Promise<void>;
  isCancelled: () => boolean;
  resolve: () => void;
  reject: (err: unknown) => void;
};

const queue: QueueJob[] = [];
let activeCount = 0;

function maxConcurrency() {
  return isMobileRuntime() ? 1 : 2;
}

function drainQueue() {
  while (activeCount < maxConcurrency() && queue.length) {
    const job = queue.shift()!;
    if (job.isCancelled()) {
      job.resolve();
      continue;
    }
    activeCount += 1;
    job
      .run()
      .then(job.resolve, job.reject)
      .finally(() => {
        activeCount -= 1;
        drainQueue();
      });
  }
}

export function clearImageQueue() {
  while (queue.length) {
    queue.shift()?.resolve();
  }
}

export function enqueueImageTask(run: () => Promise<void>, isCancelled: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    queue.push({ run, isCancelled, resolve, reject });
    drainQueue();
  });
}

// ----------------------------------------------- low-memory bitmap decoding

async function decodeImageSource(
  blob: Blob,
  maxResizeDim?: number,
): Promise<{ drawable: CanvasImageSource; width: number; height: number; release: () => void }> {
  // Chỉ truyền 1 chiều (resizeWidth) để trình duyệt luôn giữ đúng tỉ lệ gốc kể cả ảnh iPhone có EXIF xoay 90°
  if (typeof createImageBitmap === "function") {
    try {
      const options: ImageBitmapOptions = {};
      if (maxResizeDim && maxResizeDim > 0) {
        options.resizeWidth = Math.max(1, Math.round(maxResizeDim));
        options.resizeQuality = "medium";
      }
      const bitmap = await createImageBitmap(blob, options);
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Một số phiên bản Safari cũ không hỗ trợ resize options trong createImageBitmap
      try {
        const bitmap = await createImageBitmap(blob);
        return {
          drawable: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      } catch {
        /* fallback sang HTMLImageElement */
      }
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = "async";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Không giải mã được ảnh."));
      el.src = url;
    });
    return {
      drawable: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => {
        img.src = "";
        URL.revokeObjectURL(url);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/** Vẽ trang ảnh (có xoay 0/90/180/270) lên canvas với kích thước pixel mục tiêu. */
export async function drawImageSourceToCanvas(
  source: ImagePageSource,
  rotation: number,
  canvas: HTMLCanvasElement,
  targetW: number,
  targetH: number,
) {
  const rot = ((rotation % 360) + 360) % 360;
  const swapped = rot === 90 || rot === 270;
  const outW = Math.max(1, Math.round(targetW));
  const outH = Math.max(1, Math.round(targetH));

  // Nếu ảnh gốc lớn hơn kích thước cần vẽ -> giải mã thu nhỏ theo 1 chiều an toàn với EXIF xoay trên iPhone
  const needW = swapped ? outH : outW;
  const needH = swapped ? outW : outH;
  const maxSrc = Math.max(source.pixelW, source.pixelH);
  const maxNeed = Math.max(needW, needH);
  const shouldResize = maxSrc > maxNeed * 1.15;
  // Khi EXIF xoay 90/270°, đặt resizeWidth = maxNeed để dù trình duyệt resize trước hay sau EXIF cũng không bị vỡ nét hay méo tỉ lệ
  const resizeArg = shouldResize
    ? (source.orientation >= 5 && source.orientation <= 8 ? maxNeed : needW)
    : undefined;

  const decoded = await decodeImageSource(source.file, resizeArg);

  try {
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      return;
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    ctx.save();
    if (rot === 90) {
      ctx.translate(outW, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(decoded.drawable, 0, 0, outH, outW);
    } else if (rot === 180) {
      ctx.translate(outW, outH);
      ctx.rotate(Math.PI);
      ctx.drawImage(decoded.drawable, 0, 0, outW, outH);
    } else if (rot === 270) {
      ctx.translate(0, outH);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(decoded.drawable, 0, 0, outH, outW);
    } else {
      ctx.drawImage(decoded.drawable, 0, 0, outW, outH);
    }
    ctx.restore();
  } finally {
    decoded.release();
  }
}

export function renderImagePageQueued(
  page: PageItem,
  canvas: HTMLCanvasElement,
  targetW: number,
  targetH: number,
) {
  let cancelled = false;
  const source = page.imageSourceId ? state.imageSources.get(page.imageSourceId) : null;
  const promise = source
    ? enqueueImageTask(
        async () => {
          if (cancelled) {
            return;
          }
          await drawImageSourceToCanvas(source, page.rotation, canvas, targetW, targetH);
        },
        () => cancelled,
      )
    : Promise.resolve();

  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
  };
}

// ------------------------------------ canvas overlay compositing (for export)

async function loadOverlayImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Vẽ các overlay & dấu chìm / số trang lên canvas (dùng khi xuất streaming PDF nhiều ảnh). */
export async function drawOverlaysOnCanvas(
  ctx: CanvasRenderingContext2D,
  page: PageItem,
  overlays: Overlay[],
  W: number,
  H: number,
) {
  if (!overlays.length) {
    return;
  }
  const dims = pageDims(page);
  const scaleX = W / dims.w;
  const scaleY = H / dims.h;
  const scale = (scaleX + scaleY) / 2;

  for (const overlay of overlays) {
    ctx.save();
    ctx.globalAlpha = clamp(overlay.opacity, 0, 1);

    switch (overlay.type) {
      case "cover":
      case "redact":
      case "highlight": {
        if (overlay.type === "highlight") {
          ctx.globalCompositeOperation = "multiply";
        }
        ctx.fillStyle = overlay.type === "redact" ? "#000000" : overlay.color;
        if (overlay.type === "redact") {
          ctx.globalAlpha = 1;
        }
        ctx.fillRect(overlay.x * W, overlay.y * H, overlay.w * W, overlay.h * H);
        break;
      }

      case "rect": {
        const sw = overlay.strokeWidth * scale;
        const x = overlay.x * W + sw / 2;
        const y = overlay.y * H + sw / 2;
        const w = Math.max(overlay.w * W - sw, 0.5);
        const h = Math.max(overlay.h * H - sw, 0.5);
        if (overlay.fill) {
          ctx.fillStyle = overlay.fill;
          ctx.fillRect(x, y, w, h);
        }
        ctx.strokeStyle = overlay.stroke;
        ctx.lineWidth = sw;
        ctx.strokeRect(x, y, w, h);
        break;
      }

      case "ellipse": {
        const sw = overlay.strokeWidth * scale;
        const cx = (overlay.x + overlay.w / 2) * W;
        const cy = (overlay.y + overlay.h / 2) * H;
        const rx = Math.max((overlay.w * W - sw) / 2, 0.5);
        const ry = Math.max((overlay.h * H - sw) / 2, 0.5);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (overlay.fill) {
          ctx.fillStyle = overlay.fill;
          ctx.fill();
        }
        ctx.strokeStyle = overlay.stroke;
        ctx.lineWidth = sw;
        ctx.stroke();
        break;
      }

      case "line":
      case "arrow": {
        const x1 = overlay.x1 * W;
        const y1 = overlay.y1 * H;
        const x2 = overlay.x2 * W;
        const y2 = overlay.y2 * H;
        const sw = overlay.strokeWidth * scale;
        const headLen = arrowHeadLength(overlay.strokeWidth) * scale;
        let endX = x2;
        let endY = y2;
        if (overlay.type === "arrow") {
          [endX, endY] = arrowShaftEnd(x1, y1, x2, y2, headLen);
        }
        ctx.strokeStyle = overlay.stroke;
        ctx.fillStyle = overlay.stroke;
        ctx.lineWidth = sw;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        if (overlay.type === "arrow") {
          const pts = arrowHeadPoints(x1, y1, x2, y2, headLen);
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
          ctx.lineTo(pts[2][0], pts[2][1]);
          ctx.closePath();
          ctx.fill();
        }
        break;
      }

      case "pen": {
        if (overlay.points.length >= 2) {
          ctx.strokeStyle = overlay.stroke;
          ctx.lineWidth = overlay.strokeWidth * scale;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.beginPath();
          ctx.moveTo(overlay.points[0] * W, overlay.points[1] * H);
          for (let i = 2; i < overlay.points.length; i += 2) {
            ctx.lineTo(overlay.points[i] * W, overlay.points[i + 1] * H);
          }
          if (overlay.points.length === 2) {
            ctx.lineTo(overlay.points[0] * W + 0.5, overlay.points[1] * H);
          }
          ctx.stroke();
        }
        break;
      }

      case "image": {
        const asset = state.images.get(overlay.imageId);
        if (asset) {
          const img = await loadOverlayImage(asset.url);
          if (img) {
            const wPx = overlay.wPt * scale;
            const hPx = wPx * overlay.aspect;
            ctx.translate(overlay.x * W, overlay.y * H);
            ctx.rotate((overlay.angle * Math.PI) / 180);
            ctx.drawImage(img, 0, 0, wPx, hPx);
          }
        }
        break;
      }

      case "text": {
        if (!overlay.text.trim()) {
          break;
        }
        await loadFont(overlay.family, overlay.bold, overlay.italic);
        const ready = getReadyFont(overlay.family, overlay.bold, overlay.italic);
        const fontSize = overlay.size * scale;
        const lineHeight = fontSize * LINE_HEIGHT;
        const family = ready ? `"${ready.cssName}", Arial, sans-serif` : "Arial, system-ui, sans-serif";
        const weight = overlay.bold && !ready?.hasBold ? "700" : "400";
        const style = overlay.italic && !ready?.hasItalic ? "italic" : "normal";

        ctx.translate(overlay.x * W, overlay.y * H);
        ctx.rotate((overlay.angle * Math.PI) / 180);
        ctx.fillStyle = overlay.color;
        ctx.font = `${style} ${weight} ${fontSize}px ${family}`;
        ctx.textBaseline = "top";

        overlay.text.split("\n").forEach((line, idx) => {
          if (line.trim()) {
            ctx.fillText(line, 0, idx * lineHeight + fontSize * 0.12);
          }
        });
        break;
      }
    }

    ctx.restore();
  }
}

// ----------------------------------------- adaptive compression for PDF export

export function resolveExportQuality(preset: ImageQualityPreset, pageCount: number) {
  if (preset === "high") {
    return { maxDim: 2000, quality: 0.86 };
  }
  if (preset === "balanced") {
    return { maxDim: 1500, quality: 0.78 };
  }
  if (preset === "compact") {
    return { maxDim: 1120, quality: 0.68 };
  }

  // Chế độ Tự động: tự cân bằng độ nét và RAM/dung lượng theo số lượng ảnh
  if (pageCount <= 30) {
    return { maxDim: 2000, quality: 0.85 };
  }
  if (pageCount <= 120) {
    return { maxDim: 1550, quality: 0.78 };
  }
  if (pageCount <= 350) {
    return { maxDim: 1280, quality: 0.72 };
  }
  return { maxDim: 1080, quality: 0.66 };
}

/** Nén 1 trang ảnh (và overlay nếu có) thành JPEG Blob bằng 1 canvas tái sử dụng để giữ RAM cực thấp. */
export async function encodeImagePageToJpeg(
  page: PageItem,
  overlays: Overlay[],
  canvas: HTMLCanvasElement,
  options: { maxDim: number; quality: number },
): Promise<{ blob: Blob; widthPx: number; heightPx: number }> {
  const source = page.imageSourceId ? state.imageSources.get(page.imageSourceId) : null;
  const dims = pageDims(page);

  let rawW = source ? (page.rotation % 180 === 0 ? source.pixelW : source.pixelH) : Math.round(dims.w * 2);
  let rawH = source ? (page.rotation % 180 === 0 ? source.pixelH : source.pixelW) : Math.round(dims.h * 2);
  rawW = Math.max(1, rawW);
  rawH = Math.max(1, rawH);

  // Đường tắt không cần giải mã lại: chỉ dùng cho JPEG 8-bit 3 kênh màu (RGB/YCbCr), không xoay, không overlay, gọn nhẹ
  if (
    source
    && !overlays.length
    && page.rotation === 0
    && source.orientation === 1
    && source.jpegRgb8
    && Math.max(rawW, rawH) <= options.maxDim
    && source.file.size <= 650_000
  ) {
    return { blob: source.file, widthPx: rawW, heightPx: rawH };
  }

  const longest = Math.max(rawW, rawH);
  const scale = longest > options.maxDim ? options.maxDim / longest : 1;
  const widthPx = Math.max(1, Math.round(rawW * scale));
  const heightPx = Math.max(1, Math.round(rawH * scale));

  if (source) {
    await drawImageSourceToCanvas(source, page.rotation, canvas, widthPx, heightPx);
  } else {
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, widthPx, heightPx);
    }
  }

  if (overlays.length) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (ctx) {
      await drawOverlaysOnCanvas(ctx, page, overlays, widthPx, heightPx);
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Không thể nén ảnh sang JPEG."))),
      "image/jpeg",
      options.quality,
    );
  });

  return { blob, widthPx, heightPx };
}
