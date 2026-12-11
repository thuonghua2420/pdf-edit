import { api, ApiError } from "./api";
import {
  clearImageQueue,
  imagePagePoints,
  probeImageDimensions,
  yieldToUi,
} from "./imageEngine";
import { selectOnlyPage } from "./ops";
import { isPasswordError, openPdfBytes, wrongPassword } from "./pdfEngine";
import { bus, clearHistory, pushHistory, state } from "./state";
import type { ImagePageSource, PageItem, SourcePdf } from "./types";
import { passwordDialog, toast, updateBusy, withBusy } from "./ui";
import { baseName, uid } from "./util";

export const isPdfFile = (file: File) =>
  file.type === "application/pdf" || /\.pdf$/i.test(file.name);
export const isWordFile = (file: File) => /\.(docx?|rtf|odt)$/i.test(file.name);
export const isImageFile = (file: File) =>
  /^image\/(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.type)
  || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name);

export const isSupportedFile = (file: File) =>
  isPdfFile(file) || isWordFile(file) || isImageFile(file);

async function addImageSource(file: File): Promise<PageItem> {
  const { width, height, orientation, jpegRgb8 } = await probeImageDimensions(file);
  const { baseW, baseH } = imagePagePoints(width, height);
  const source: ImagePageSource = {
    id: uid(),
    file,
    fileName: file.name,
    mime: file.type || (/\.png$/i.test(file.name) ? "image/png" : "image/jpeg"),
    pixelW: width,
    pixelH: height,
    orientation,
    jpegRgb8,
  };
  state.imageSources.set(source.id, source);
  return {
    id: uid(),
    sourceId: null,
    imageSourceId: source.id,
    sourceName: file.name,
    pageIndex: 0,
    baseW,
    baseH,
    intrinsicRotate: 0,
    rotation: 0,
    overlays: [],
  };
}

async function openWithPassword(bytes: ArrayBuffer, fileName: string) {
  try {
    return { pdfDoc: await openPdfBytes(bytes), bytes };
  } catch (error) {
    if (!isPasswordError(error)) {
      throw error;
    }
  }

  let wrong = false;
  for (;;) {
    const password = await passwordDialog(fileName, wrong);
    if (password === null) {
      return null;
    }
    try {
      const unlocked = await api.unlock(bytes, password);
      return { pdfDoc: await openPdfBytes(unlocked), bytes: unlocked };
    } catch (error) {
      if (error instanceof ApiError && error.code === "PASSWORD_WRONG") {
        wrong = true;
        continue;
      }
      if (isPasswordError(error) && wrongPassword(error)) {
        wrong = true;
        continue;
      }
      throw error;
    }
  }
}

async function addPdfSource(bytes: ArrayBuffer, fileName: string): Promise<PageItem[] | null> {
  const opened = await openWithPassword(bytes, fileName);
  if (!opened) {
    return null;
  }

  const source: SourcePdf = { id: uid(), fileName, bytes: opened.bytes, pdfDoc: opened.pdfDoc };
  state.sources.set(source.id, source);

  const pages: PageItem[] = [];
  for (let index = 0; index < opened.pdfDoc.numPages; index += 1) {
    const pdfPage = await opened.pdfDoc.getPage(index + 1);
    const viewport = pdfPage.getViewport({ scale: 1 });
    pages.push({
      id: uid(),
      sourceId: source.id,
      imageSourceId: null,
      sourceName: fileName,
      pageIndex: index,
      baseW: viewport.width,
      baseH: viewport.height,
      intrinsicRotate: pdfPage.rotate,
      rotation: 0,
      overlays: [],
    });
    if (index % 12 === 11) {
      updateBusy(`Đang đọc ${fileName} (${index + 1}/${opened.pdfDoc.numPages} trang)...`);
      await yieldToUi();
    }
  }
  return pages;
}

/**
 * Nhập tệp: PDF, Word (qua máy chủ) hoặc ảnh.
 * - Ảnh được giữ trực tiếp ở dạng tham chiếu File/Blob trên thiết bị (chỉ đọc header kích thước ~64 KB),
 *   không giải mã toàn bộ hay dựng PDF trung gian vào RAM — chịu tải mượt 100 - 1.000+ ảnh trên iPhone.
 */
export async function importFiles(input: FileList | File[]) {
  const all = [...input];
  const files = all.filter(isSupportedFile);
  const skipped = all.length - files.length;

  if (!files.length) {
    toast("Chỉ hỗ trợ PDF, Word (.doc/.docx) hoặc ảnh (PNG, JPG, WebP, HEIC).", "error");
    return;
  }

  const wasEmpty = state.pages.length === 0;
  const added: PageItem[] = [];
  const failures: string[] = [];

  await withBusy(`Đang nhập ${files.length} tệp...`, async () => {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      try {
        if (isImageFile(file)) {
          if (index % 8 === 0 || index === files.length - 1) {
            updateBusy(`Đang đọc ảnh ${index + 1} / ${files.length}...`);
            await yieldToUi();
          }
          const page = await addImageSource(file);
          added.push(page);
        } else if (isWordFile(file)) {
          updateBusy(`Đang chuyển ${file.name} sang PDF (${index + 1}/${files.length})...`);
          const bytes = await api.wordToPdf(file);
          const pages = await addPdfSource(bytes, `${baseName(file.name)}.pdf`);
          if (pages) {
            added.push(...pages);
          }
        } else {
          updateBusy(`Đang đọc ${file.name} (${index + 1}/${files.length})...`);
          const bytes = await file.arrayBuffer();
          const pages = await addPdfSource(bytes, file.name);
          if (pages) {
            added.push(...pages);
          }
        }
      } catch (error) {
        failures.push(`${file.name}: ${error instanceof Error ? error.message : "không đọc được"}`);
      }
    }
  });

  if (added.length) {
    pushHistory();
    state.pages.push(...added);
    if (wasEmpty) {
      const first = files.find((file) => !failures.some((failure) => failure.startsWith(file.name)));
      const allImages = files.length > 1 && files.every(isImageFile);
      state.fileName = allImages ? `anh-ghep-${added.length}-trang` : baseName(first?.name ?? "tai-lieu");
      clearHistory();
    }
    selectOnlyPage(added[0].id);
    bus.emit("pages", "selection", "active", "doc");
    toast(
      `Đã thêm ${added.length} trang từ ${files.length - failures.length} tệp${skipped ? ` · bỏ qua ${skipped} tệp không hỗ trợ` : ""}.`,
      "success",
    );
  } else if (!failures.length && skipped === 0) {
    // người dùng đã hủy mật khẩu
  }

  if (failures.length <= 3) {
    for (const failure of failures) {
      toast(failure, "error");
    }
  } else {
    toast(`Không đọc được ${failures.length} tệp (ví dụ: ${failures[0]}).`, "error");
  }
}

export async function closeDocument() {
  clearImageQueue();
  for (const source of state.sources.values()) {
    void source.pdfDoc.destroy();
  }
  for (const asset of state.images.values()) {
    URL.revokeObjectURL(asset.url);
  }
  state.sources.clear();
  state.imageSources.clear();
  state.images.clear();
  state.pages = [];
  state.selectedPageIds = new Set();
  state.activePageId = "";
  state.anchorPageId = "";
  state.selected = null;
  state.fileName = "tai-lieu";
  state.zoomMode = "fit-width";
  clearHistory();
  bus.emit("pages", "selection", "active", "doc", "zoom");
}
