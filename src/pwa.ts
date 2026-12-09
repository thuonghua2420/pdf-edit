import { icon } from "./icons";
import { importFiles } from "./importer";
import { openModal, toast } from "./ui";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface LaunchParams {
  files?: { getFile: () => Promise<File> }[];
}

declare global {
  interface Window {
    launchQueue?: {
      setConsumer: (consumer: (params: LaunchParams) => void) => void;
    };
  }
}

export type InstallMode = "prompt" | "ios" | null;

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let initialized = false;
const subscribers = new Set<() => void>();

function notify() {
  for (const fn of subscribers) {
    fn();
  }
}

export function onPwaChange(fn: () => void) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone)
    || window.matchMedia?.("(display-mode: standalone)").matches
    || window.matchMedia?.("(display-mode: window-controls-overlay)").matches
    || window.matchMedia?.("(display-mode: minimal-ui)").matches
  );
}

export function isIosSafari(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const safari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  return ios && safari;
}

export function isMobileDevice(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return window.matchMedia?.("(pointer: coarse)").matches || window.innerWidth <= 768;
}

export function isOffline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

export function canInstallApp(): InstallMode {
  if (isStandalone()) {
    return null;
  }
  if (deferredPrompt) {
    return "prompt";
  }
  if (isIosSafari()) {
    return "ios";
  }
  return null;
}

export function hasPendingUpdate(): boolean {
  return waitingWorker !== null;
}

export function applyPendingUpdate() {
  if (waitingWorker) {
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
  }
}

export function syncThemeColor(theme: "light" | "dark") {
  const color = theme === "dark" ? "#151829" : "#ffffff";
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  meta.content = color;
}

function openIosInstallGuide() {
  openModal({
    title: "Cài vào Màn hình chính",
    subtitle: "Dùng Support PDF như ứng dụng gốc trên iPhone / iPad",
    width: 440,
    body: `
      <div class="install-steps">
        <div class="install-step">
          <span class="install-num">1</span>
          <div>
            <strong>Nhấn nút Chia sẻ ${icon("share", 15)}</strong>
            <p>Biểu tượng mũi tên hướng lên ở thanh công cụ dưới cùng của Safari.</p>
          </div>
        </div>
        <div class="install-step">
          <span class="install-num">2</span>
          <div>
            <strong>Chọn “Thêm vào MH chính”</strong>
            <p>Cuộn xuống trong menu chia sẻ và chạm vào <b>Thêm vào MH chính</b> (Add to Home Screen).</p>
          </div>
        </div>
        <div class="install-step">
          <span class="install-num">3</span>
          <div>
            <strong>Chạm “Thêm” để hoàn tất</strong>
            <p>Biểu tượng <b>Support PDF</b> sẽ xuất hiện trên màn hình chính và mở toàn màn hình như ứng dụng riêng.</p>
          </div>
        </div>
      </div>`,
    footer: `<button class="btn primary" data-close>Đã hiểu</button>`,
  });
}

function openGenericInstallGuide() {
  openModal({
    title: "Ghim vào Màn hình chính",
    subtitle: "Chạy toàn màn hình, mở nhanh và hoạt động ngoại tuyến",
    width: 440,
    body: `
      <div class="install-steps">
        <div class="install-step">
          <span class="install-num">1</span>
          <div>
            <strong>Mở menu trình duyệt</strong>
            <p>Chạm biểu tượng <b>⋮</b> (Chrome/Edge) hoặc nút <b>Chia sẻ</b> (Safari).</p>
          </div>
        </div>
        <div class="install-step">
          <span class="install-num">2</span>
          <div>
            <strong>Chọn “Cài đặt ứng dụng” hoặc “Thêm vào Màn hình chính”</strong>
            <p>Ứng dụng sẽ chạy không thanh địa chỉ và giữ trọn tính năng xử lý PDF ngay trên máy.</p>
          </div>
        </div>
      </div>`,
    footer: `<button class="btn primary" data-close>Đóng</button>`,
  });
}

export async function triggerInstallApp() {
  if (deferredPrompt) {
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    notify();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") {
        toast("Đang cài đặt Support PDF vào thiết bị…", "success");
      }
    } catch {
      /* người dùng hủy hoặc trình duyệt chặn */
    }
    return;
  }

  if (isIosSafari()) {
    openIosInstallGuide();
  } else {
    openGenericInstallGuide();
  }
}

function updateStandaloneAttribute() {
  document.documentElement.dataset.standalone = isStandalone() ? "true" : "false";
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || import.meta.env.DEV) {
    return;
  }

  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!refreshing) {
      refreshing = true;
      window.location.reload();
    }
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((registration) => {
        const trackWaiting = (worker: ServiceWorker | null) => {
          if (!worker) {
            return;
          }
          waitingWorker = worker;
          notify();
          toast("Có phiên bản mới của Support PDF — mở menu để cập nhật.", "info", 5500);
        };

        if (registration.waiting) {
          trackWaiting(registration.waiting);
        }

        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) {
            return;
          }
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              trackWaiting(installing);
            }
          });
        });
      })
      .catch(() => {
        /* không đăng ký được SW (ví dụ HTTP không phải localhost) — bỏ qua */
      });
  });
}

function registerFileHandler() {
  if (!window.launchQueue) {
    return;
  }
  window.launchQueue.setConsumer((params) => {
    const handles = params.files ?? [];
    if (!handles.length) {
      return;
    }
    void Promise.all(handles.map((handle) => handle.getFile())).then((files) => {
      if (files.length) {
        void importFiles(files);
      }
    });
  });
}

export function initPwa() {
  if (initialized) {
    return;
  }
  initialized = true;

  updateStandaloneAttribute();
  window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", () => {
    updateStandaloneAttribute();
    notify();
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    updateStandaloneAttribute();
    notify();
    toast("Đã cài đặt Support PDF! Bạn có thể mở từ màn hình chính.", "success");
  });

  window.addEventListener("online", () => {
    notify();
    toast("Đã khôi phục kết nối mạng.", "info", 2400);
  });
  window.addEventListener("offline", () => {
    notify();
    toast("Đang ngoại tuyến — chỉnh sửa và xuất PDF cơ bản vẫn hoạt động bình thường.", "info", 4200);
  });

  registerFileHandler();
  registerServiceWorker();
}
