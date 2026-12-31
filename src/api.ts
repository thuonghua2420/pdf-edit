import { arrayBufferToBase64 } from "./util";

export class ApiError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function postJson(path: string, body: unknown, fallbackMessage: string) {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    const message = typeof navigator !== "undefined" && !navigator.onLine
      ? "Bạn đang ngoại tuyến. Tính năng này cần kết nối máy chủ xử lý PDF."
      : "Không kết nối được máy chủ xử lý PDF. Hãy chạy `npm run dev` hoặc start-all.bat.";
    throw new ApiError(message);
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
    const message = response.status === 404
      ? "Chưa có dịch vụ xử lý PDF tại địa chỉ này. Hãy cập nhật bản triển khai rồi thử lại."
      : response.status === 413
        ? "Tệp vượt giới hạn gửi lên máy chủ. Hãy giảm số trang hoặc xuất PDF không bật tối ưu/mật khẩu."
        : fallbackMessage;
    throw new ApiError(payload?.error || message, payload?.code);
  }

  if (response.headers.get("Content-Type")?.includes("text/html")) {
    throw new ApiError("Máy chủ trả về trang web thay vì tệp. Hãy kiểm tra dịch vụ xử lý PDF.");
  }
  return response.arrayBuffer();
}

export type Redaction = { pageIndex: number; rect: [number, number, number, number] };

export const api = {
  unlock: (bytes: ArrayBuffer, password: string) =>
    postJson("/api/unlock", { pdfBase64: arrayBufferToBase64(bytes), password }, "Không thể mở khóa PDF."),

  finalize: (
    bytes: Uint8Array,
    options: { redactions: Redaction[]; optimize: boolean; password: string; restrict: boolean },
  ) =>
    postJson(
      "/api/finalize",
      { pdfBase64: arrayBufferToBase64(bytes), ...options },
      "Không thể hoàn tất PDF.",
    ),

  editText: (body: Record<string, unknown>) =>
    postJson("/api/edit-text", body, "Không thể sửa text PDF."),

  toImages: (bytes: Uint8Array, options: { fileName: string; format: string; dpi: number; quality: number }) =>
    postJson(
      "/api/pdf-to-images",
      { pdfBase64: arrayBufferToBase64(bytes), pageRange: "all", ...options },
      "Không thể chuyển PDF sang hình ảnh.",
    ),

  toWord: (bytes: Uint8Array, options: { fileName: string; mode: string }) =>
    postJson(
      "/api/pdf-to-word",
      { pdfBase64: arrayBufferToBase64(bytes), pageRange: "all", dpi: 150, ...options },
      "Không thể chuyển PDF sang Word.",
    ),

  wordToPdf: async (file: File) =>
    postJson(
      "/api/word-to-pdf",
      { fileBase64: arrayBufferToBase64(await file.arrayBuffer()), fileName: file.name },
      "Không thể chuyển Word sang PDF.",
    ),
};
