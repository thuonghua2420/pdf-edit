import { openApplyPagesDialog } from "./applyPagesDialog";
import { openExportDialog } from "./exportDialog";
import { loadFontList } from "./fonts";
import { closeDocument, importFiles, isSupportedFile } from "./importer";
import { initInspector } from "./inspector";
import { icon, type IconName } from "./icons";
import { openSignatureDialog, openStampDialog } from "./insertDialogs";
import {
  duplicateOverlay,
  removeOverlay,
  requestReveal,
  setActivePage,
  setTool,
  setZoomMode,
  zoomBy,
} from "./ops";
import {
  applyPendingUpdate,
  canInstallApp,
  hasPendingUpdate,
  initPwa,
  isOffline,
  isStandalone,
  onPwaChange,
  syncThemeColor,
  triggerInstallApp,
} from "./pwa";
import { initSearch, openSearch } from "./search";
import { chooseImageToInsert, initShortcuts, openShortcutsDialog } from "./shortcuts";
import {
  bus,
  canRedo,
  canUndo,
  editsSinceOpen,
  redo,
  selectedOverlay,
  state,
  undo,
} from "./state";
import { initThumbs } from "./thumbs";
import type { ToolId } from "./types";
import { confirmDialog, openModal, openPopover, pickFiles, toast } from "./ui";
import { escapeHtml, storageSet } from "./util";
import { editSelectedText, initViewer } from "./viewer";

type ToolDef = { id: ToolId; icon: IconName; label: string; key: string };

const TOOL_DEFS: Record<string, ToolDef> = {
  select: { id: "select", icon: "pointer", label: "Chọn", key: "V" },
  text: { id: "text", icon: "type", label: "Chữ", key: "T" },
  "edit-text": { id: "edit-text", icon: "edit-text", label: "Sửa gốc", key: "E" },
  highlight: { id: "highlight", icon: "highlighter", label: "Tô sáng", key: "H" },
  pen: { id: "pen", icon: "pencil", label: "Bút vẽ", key: "P" },
  rect: { id: "rect", icon: "square", label: "Chữ nhật", key: "R" },
  ellipse: { id: "ellipse", icon: "circle", label: "Elip", key: "O" },
  line: { id: "line", icon: "minus", label: "Đường thẳng", key: "L" },
  arrow: { id: "arrow", icon: "arrow-up-right", label: "Mũi tên", key: "A" },
  cover: { id: "cover", icon: "square", label: "Che", key: "W" },
  redact: { id: "redact", icon: "eye-off", label: "Xóa thật", key: "X" },
};

const SHAPE_TOOLS: ToolId[] = ["rect", "ellipse", "line", "arrow"];
let lastShape: ToolId = "rect";

const LOGO = `<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect width="32" height="32" rx="9" fill="url(#lg)"/><defs><linearGradient id="lg" x1="0" y1="0" x2="32" y2="32"><stop stop-color="#6366f1"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs><path d="M10 7h8l5 5v13a1 1 0 0 1-1 1H10a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" fill="#fff" fill-opacity=".95"/><path d="M18 7v5h5" fill="none" stroke="#6366f1" stroke-width="1.6" stroke-linejoin="round"/><path d="M12.5 17.5h7M12.5 21h4.5" stroke="#6366f1" stroke-width="1.7" stroke-linecap="round"/></svg>`;

const ACCEPT = ".pdf,.doc,.docx,.rtf,.odt,.png,.jpg,.jpeg,.webp,.gif,.bmp,.heic,.heif,application/pdf,image/*";

async function addFiles() {
  const files = await pickFiles(ACCEPT, true);
  if (files.length) {
    await importFiles(files);
  }
}

function toolButton(tool: ToolDef) {
  return `
    <button class="rail-btn ${state.tool === tool.id ? "on" : ""}" data-tool="${tool.id}" data-tip="${tool.label} (${tool.key})" aria-label="${tool.label}" aria-pressed="${state.tool === tool.id}" ${state.pages.length || tool.id === "select" ? "" : "disabled"}>
      ${icon(tool.icon, 21)}
      <span>${tool.label}</span>
    </button>`;
}

function renderRail(rail: HTMLElement) {
  const shapeDef = TOOL_DEFS[lastShape];
  const shapeActive = SHAPE_TOOLS.includes(state.tool);
  const disabled = state.pages.length ? "" : "disabled";
  const pageIdx = Math.max(state.pages.findIndex((page) => page.id === state.activePageId), 0);
  const pageLabel = state.pages.length ? `${pageIdx + 1}/${state.pages.length}` : "Trang";
  const hasInspectorContext = Boolean(selectedOverlay()) || state.tool !== "select";

  rail.innerHTML = `
    <button class="rail-btn dock-pin ${state.leftOpen ? "on" : ""}" data-dock="pages" aria-label="Danh sách trang" ${disabled}>
      ${icon("layers", 20)}
      <span>${pageLabel}</span>
    </button>
    <div class="rail-scroll">
      ${toolButton(TOOL_DEFS.select)}
      <div class="rail-sep"></div>
      ${toolButton(TOOL_DEFS.text)}
      ${toolButton(TOOL_DEFS["edit-text"])}
      ${toolButton(TOOL_DEFS.highlight)}
      ${toolButton(TOOL_DEFS.pen)}
      <div class="rail-group">
        <button class="rail-btn ${shapeActive ? "on" : ""}" data-tool="${lastShape}" data-shape-trigger data-tip="Hình vẽ: ${shapeDef.label} (${shapeDef.key})" aria-label="Hình vẽ" ${disabled}>
          ${icon(shapeDef.icon, 21)}
          <span>Hình vẽ</span>
        </button>
        <button class="rail-caret" data-flyout="shapes" aria-label="Chọn loại hình" ${disabled}>${icon("chevron-right", 12)}</button>
      </div>
      <div class="rail-sep"></div>
      ${toolButton(TOOL_DEFS.cover)}
      ${toolButton(TOOL_DEFS.redact)}
      <div class="rail-sep"></div>
      <button class="rail-btn" data-insert data-tip="Chèn ảnh, chữ ký, con dấu" aria-label="Chèn" ${disabled}>
        ${icon("image", 21)}
        <span>Chèn</span>
      </button>
    </div>
    <button class="rail-btn dock-pin ${state.rightOpen ? "on" : ""} ${hasInspectorContext ? "has-badge" : ""}" data-dock="inspector" aria-label="Thuộc tính và tùy chỉnh" ${disabled}>
      ${icon("sliders", 20)}
      <span>Tùy chỉnh</span>
    </button>`;
}

function openInsertMenu(anchor: HTMLElement) {
  const popover = openPopover(
    anchor,
    `
    <div class="menu">
      <button class="menu-item" data-insert-kind="image">${icon("image", 18)}<span><b>Ảnh</b><small>PNG, JPG, WebP… <kbd>I</kbd></small></span></button>
      <button class="menu-item" data-insert-kind="signature">${icon("signature", 18)}<span><b>Chữ ký</b><small>Vẽ tay hoặc gõ tên <kbd>S</kbd></small></span></button>
      <button class="menu-item" data-insert-kind="stamp">${icon("stamp", 18)}<span><b>Con dấu</b><small>Đã duyệt, Mật, Bản sao…</small></span></button>
    </div>`,
    { title: "Chèn vào trang" },
  );
  popover.el.addEventListener("click", (event) => {
    const kind = (event.target as HTMLElement).closest<HTMLElement>("[data-insert-kind]")?.dataset.insertKind;
    if (!kind) {
      return;
    }
    popover.close();
    if (kind === "image") void chooseImageToInsert();
    else if (kind === "signature") openSignatureDialog();
    else openStampDialog();
  });
}

function openShapeMenu(anchor: HTMLElement) {
  const popover = openPopover(
    anchor,
    `<div class="menu">${SHAPE_TOOLS.map((id) => {
      const def = TOOL_DEFS[id];
      return `<button class="menu-item compact ${state.tool === id ? "on" : ""}" data-shape="${id}">${icon(def.icon, 18)}<span><b>${def.label}</b></span><kbd>${def.key}</kbd></button>`;
    }).join("")}</div>`,
    { title: "Chọn loại hình vẽ" },
  );
  popover.el.addEventListener("click", (event) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-shape]")?.dataset.shape as ToolId | undefined;
    if (id) {
      lastShape = id;
      setTool(id);
      popover.close();
    }
  });
}

function openRenameDialog() {
  openModal({
    title: "Đổi tên tài liệu",
    width: 400,
    body: `
      <label class="field">
        <span class="field-label">Tên tệp</span>
        <div class="input-suffix">
          <input type="text" id="rename-input" value="${escapeHtml(state.fileName)}" data-autofocus />
          <span>.pdf</span>
        </div>
      </label>`,
    footer: `
      <button class="btn" data-close>Hủy</button>
      <button class="btn primary" id="rename-save">Lưu tên</button>`,
    onMount: ({ el, close }) => {
      const input = el.querySelector<HTMLInputElement>("#rename-input")!;
      const save = () => {
        const next = input.value.trim();
        if (next) {
          state.fileName = next;
          bus.emit("doc");
        }
        close();
      };
      el.querySelector("#rename-save")?.addEventListener("click", save);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        }
      });
    },
  });
}

function zoomPercent() {
  return `${Math.round(state.scale * 75)}%`;
}

const narrowScreen = () => window.innerWidth <= 1020;
const mobileScreen = () => window.innerWidth <= 768;

function attachPanelSwipe(panel: HTMLElement, onClose: () => void) {
  let startY = 0;
  let deltaY = 0;
  let tracking = false;

  panel.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || !mobileScreen()) {
      return;
    }
    const target = event.target as HTMLElement;
    const inHeader = Boolean(target.closest(".sheet-grabber, .panel-header"));
    if (!inHeader || target.closest("button, input, select, textarea, a")) {
      return;
    }
    tracking = true;
    startY = event.clientY;
    deltaY = 0;
    panel.style.transition = "none";
    panel.setPointerCapture?.(event.pointerId);
  });

  panel.addEventListener("pointermove", (event) => {
    if (!tracking) {
      return;
    }
    deltaY = Math.max(0, event.clientY - startY);
    panel.style.transform = `translateY(${deltaY}px)`;
  });

  const end = (event: PointerEvent) => {
    if (!tracking) {
      return;
    }
    tracking = false;
    if (panel.hasPointerCapture?.(event.pointerId)) {
      panel.releasePointerCapture(event.pointerId);
    }
    panel.style.transition = "";
    panel.style.transform = "";
    if (deltaY > 72) {
      onClose();
    }
  };

  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
}

export function bootstrap(root: HTMLElement) {
  document.documentElement.dataset.theme = state.theme;
  syncThemeColor(state.theme);
  initPwa();

  if (narrowScreen()) {
    // Màn hình hẹp: hai bảng bên phủ lên vùng xem, nên mặc định thu gọn.
    state.leftOpen = false;
    state.rightOpen = false;
  }

  root.innerHTML = `
    <div class="app" id="app-shell">
      <header class="topbar">
        <div class="brand">${LOGO}<span class="brand-name">Support PDF</span></div>
        <div class="doc-title" id="doc-title"></div>
        <div class="topbar-group" id="tb-history"></div>
        <div class="spacer"></div>
        <span class="offline-pill" id="offline-pill" hidden>${icon("wifi-off", 13)}<span>Ngoại tuyến</span></span>
        <div class="topbar-group" id="tb-view"></div>
        <div class="topbar-group" id="tb-actions"></div>
      </header>

      <div class="workspace">
        <nav class="rail" id="rail" aria-label="Công cụ"></nav>
        <div class="sheet-backdrop" id="sheet-backdrop" hidden></div>
        <aside class="panel panel-left" id="thumbs" aria-label="Trang"></aside>
        <main class="stage" id="stage">
          <div class="viewer-scroll" id="viewer"></div>
          <div class="selection-bar" id="selection-bar" hidden></div>
          <div class="float-nav" id="float-nav"></div>
          <div class="welcome" id="welcome"></div>
          <div class="busy-overlay" id="busy" hidden></div>
          <div class="drop-overlay" id="drop-overlay" hidden>
            <div>${icon("upload", 40)}<strong>Thả tệp vào đây</strong><span>PDF, Word hoặc ảnh sẽ được thêm vào cuối tài liệu</span></div>
          </div>
        </main>
        <aside class="panel panel-right" id="inspector" aria-label="Thuộc tính"></aside>
      </div>
    </div>`;

  const shell = root.querySelector("#app-shell") as HTMLElement;
  const stage = root.querySelector("#stage") as HTMLElement;
  const rail = root.querySelector("#rail") as HTMLElement;
  const thumbsPanel = root.querySelector("#thumbs") as HTMLElement;
  const inspectorPanel = root.querySelector("#inspector") as HTMLElement;
  const sheetBackdrop = root.querySelector("#sheet-backdrop") as HTMLElement;
  const selectionBar = root.querySelector("#selection-bar") as HTMLElement;
  const docTitle = root.querySelector("#doc-title") as HTMLElement;
  const offlinePill = root.querySelector("#offline-pill") as HTMLElement;
  const tbHistory = root.querySelector("#tb-history") as HTMLElement;
  const tbView = root.querySelector("#tb-view") as HTMLElement;
  const tbActions = root.querySelector("#tb-actions") as HTMLElement;
  const welcome = root.querySelector("#welcome") as HTMLElement;
  const floatNav = root.querySelector("#float-nav") as HTMLElement;
  const busy = root.querySelector("#busy") as HTMLElement;
  const dropOverlay = root.querySelector("#drop-overlay") as HTMLElement;

  const closeNarrowPanels = () => {
    if (!state.leftOpen && !state.rightOpen) {
      return;
    }
    state.leftOpen = false;
    state.rightOpen = false;
    applyPanels();
  };

  const toggleLeftPanel = () => {
    state.leftOpen = !state.leftOpen;
    if (state.leftOpen && narrowScreen()) state.rightOpen = false;
    if (!narrowScreen()) storageSet("pdf.leftOpen", state.leftOpen);
    applyPanels();
  };

  const toggleRightPanel = () => {
    state.rightOpen = !state.rightOpen;
    if (state.rightOpen && narrowScreen()) state.leftOpen = false;
    if (!narrowScreen()) storageSet("pdf.rightOpen", state.rightOpen);
    applyPanels();
  };

  const toggleTheme = () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    storageSet("pdf.theme", state.theme);
    document.documentElement.dataset.theme = state.theme;
    syncThemeColor(state.theme);
    renderActions();
  };

  const confirmCloseDocument = async () => {
    const confirmed = editsSinceOpen() === 0 || await confirmDialog({
      title: "Đóng tài liệu?",
      message: "Mọi chỉnh sửa chưa xuất ra tệp sẽ bị mất.",
      confirmLabel: "Đóng tài liệu",
      danger: true,
    });
    if (confirmed) {
      closeNarrowPanels();
      await closeDocument();
    }
  };

  const openMoreMenu = (anchor: HTMLElement) => {
    const hasDoc = state.pages.length > 0;
    const standalone = isStandalone();
    const updateReady = hasPendingUpdate();
    const popover = openPopover(
      anchor,
      `
      <div class="menu">
        <button class="menu-item" data-more="add">${icon("file-plus-2", 18)}<span><b>Thêm tệp</b><small>PDF, Word hoặc ảnh</small></span></button>
        ${hasDoc ? `<button class="menu-item" data-more="search">${icon("search", 18)}<span><b>Tìm trong tài liệu</b><small>Tìm nhanh chữ, hỗ trợ bỏ dấu</small></span></button>` : ""}
        ${hasDoc ? `<button class="menu-item" data-more="rename">${icon("edit-text", 18)}<span><b>Đổi tên tệp</b><small>${escapeHtml(state.fileName)}.pdf</small></span></button>` : ""}
        ${hasDoc ? `<button class="menu-item" data-more="fit-width">${icon("fit-width", 18)}<span><b>Vừa chiều rộng màn hình</b><small>Thu phóng hiện tại: ${zoomPercent()}</small></span></button>` : ""}
        ${hasDoc ? `<button class="menu-item" data-more="fit-page">${icon("fit-page", 18)}<span><b>Vừa trọn cả trang</b><small>Xem tổng quan một trang</small></span></button>` : ""}
        <button class="menu-item" data-more="theme">${icon(state.theme === "dark" ? "sun" : "moon", 18)}<span><b>${state.theme === "dark" ? "Chuyển giao diện sáng" : "Chuyển giao diện tối"}</b></span></button>
        ${!standalone ? `<button class="menu-item" data-more="install">${icon("smartphone", 18)}<span><b>Ghim vào Màn hình chính</b><small>Cài thành ứng dụng độc lập, mở nhanh &amp; dùng ngoại tuyến</small></span></button>` : ""}
        ${updateReady ? `<button class="menu-item" data-more="update">${icon("refresh", 18)}<span><b>Cập nhật phiên bản mới</b><small>Tải lại để áp dụng bản mới nhất</small></span></button>` : ""}
        <button class="menu-item" data-more="help">${icon("keyboard", 18)}<span><b>Phím tắt</b><small>Danh sách phím tắt trên bàn phím</small></span></button>
        ${hasDoc ? `<button class="menu-item danger" data-more="close">${icon("x", 18)}<span><b>Đóng tài liệu</b><small>Trở về màn hình chính</small></span></button>` : ""}
      </div>`,
      { side: "sheet", title: hasDoc ? `${state.fileName}.pdf` : "Support PDF" },
    );

    popover.el.addEventListener("click", (event) => {
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-more]")?.dataset.more;
      if (!action) {
        return;
      }
      popover.close();
      switch (action) {
        case "add":
          void addFiles();
          break;
        case "search":
          openSearch();
          break;
        case "rename":
          openRenameDialog();
          break;
        case "fit-width":
          setZoomMode("fit-width");
          break;
        case "fit-page":
          setZoomMode("fit-page");
          break;
        case "theme":
          toggleTheme();
          break;
        case "install":
          void triggerInstallApp();
          break;
        case "update":
          applyPendingUpdate();
          break;
        case "help":
          openShortcutsDialog();
          break;
        case "close":
          void confirmCloseDocument();
          break;
      }
    });
  };

  // --------------------------------------------------------------- topbar
  const renderTitle = () => {
    const hasDoc = state.pages.length > 0;
    const edits = editsSinceOpen();
    shell.dataset.hasDoc = hasDoc ? "true" : "false";
    docTitle.innerHTML = `
      <div class="title-box ${hasDoc ? "" : "empty"}">
        ${icon("file-text", 17)}
        <input id="title-input" value="${hasDoc ? escapeHtml(state.fileName) : ""}" placeholder="Chưa có tài liệu" aria-label="Tên tài liệu" ${hasDoc ? "" : "disabled"} spellcheck="false" />
        <span class="title-ext">.pdf</span>
      </div>
      ${hasDoc ? `<span class="chip-status ${edits ? "dirty" : ""}">${edits ? `${edits} thay đổi` : "Chưa chỉnh sửa"}</span>
      <button class="icon-btn desktop-only" id="close-doc" data-tip="Đóng tài liệu" aria-label="Đóng tài liệu">${icon("x", 16)}</button>` : ""}`;
  };

  const renderHistory = () => {
    tbHistory.innerHTML = `
      <button class="icon-btn" id="btn-undo" data-tip="Hoàn tác (Ctrl+Z)" aria-label="Hoàn tác" ${canUndo() ? "" : "disabled"}>${icon("undo", 19)}</button>
      <button class="icon-btn" id="btn-redo" data-tip="Làm lại (Ctrl+Y)" aria-label="Làm lại" ${canRedo() ? "" : "disabled"}>${icon("redo", 19)}</button>`;
  };

  const renderActions = () => {
    const hasDoc = state.pages.length > 0;
    const installable = canInstallApp();
    offlinePill.hidden = !isOffline();

    tbView.innerHTML = `
      <button class="icon-btn desktop-only" id="btn-search" data-tip="Tìm kiếm (Ctrl+F)" aria-label="Tìm kiếm" ${hasDoc ? "" : "disabled"}>${icon("search", 19)}</button>
      <button class="icon-btn desktop-only ${state.leftOpen ? "on" : ""}" id="btn-left" data-tip="Ẩn/hiện danh sách trang" aria-label="Danh sách trang">${icon("panel-left", 19)}</button>
      <button class="icon-btn desktop-only ${state.rightOpen ? "on" : ""}" id="btn-right" data-tip="Ẩn/hiện thuộc tính" aria-label="Thuộc tính">${icon("panel-right", 19)}</button>
      <button class="icon-btn ${hasDoc ? "desktop-only" : ""}" id="btn-theme" data-tip="${state.theme === "dark" ? "Giao diện sáng" : "Giao diện tối"}" aria-label="Đổi giao diện">${icon(state.theme === "dark" ? "sun" : "moon", 19)}</button>
      <button class="icon-btn desktop-only" id="btn-help" data-tip="Phím tắt (?)" aria-label="Phím tắt">${icon("keyboard", 19)}</button>`;

    tbActions.innerHTML = `
      ${installable ? `<button class="btn install-btn" id="btn-install" data-tip="Cài thành ứng dụng trên thiết bị">${icon("smartphone", 16)}<span class="btn-label">Cài app</span></button>` : ""}
      <button class="btn desktop-only" id="btn-add">${icon("file-plus-2", 17)}<span>Thêm tệp</span></button>
      <button class="btn primary ${hasDoc ? "" : "desktop-only"}" id="btn-export" ${hasDoc ? "" : "disabled"}>${icon("download", 17)}<span class="btn-label">Xuất tệp</span><span class="btn-label-short">Xuất</span></button>
      <button class="icon-btn mobile-only" id="btn-more" aria-label="Thêm tùy chọn">${icon("more", 20)}</button>`;
  };

  root.querySelector(".topbar")?.addEventListener("click", async (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("button");
    if (!target) {
      return;
    }
    switch (target.id) {
      case "btn-undo":
        undo();
        break;
      case "btn-redo":
        redo();
        break;
      case "btn-search":
        openSearch();
        break;
      case "btn-left":
        toggleLeftPanel();
        break;
      case "btn-right":
        toggleRightPanel();
        break;
      case "btn-theme":
        toggleTheme();
        break;
      case "btn-help":
        openShortcutsDialog();
        break;
      case "btn-install":
        await triggerInstallApp();
        break;
      case "btn-add":
        await addFiles();
        break;
      case "btn-export":
        openExportDialog();
        break;
      case "btn-more":
        openMoreMenu(target);
        break;
      case "close-doc":
        await confirmCloseDocument();
        break;
    }
  });

  docTitle.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.id === "title-input") {
      state.fileName = target.value;
    }
  });

  const applyPanels = () => {
    shell.dataset.left = state.leftOpen ? "open" : "closed";
    shell.dataset.right = state.rightOpen ? "open" : "closed";
    const overlayOpen = narrowScreen() && (state.leftOpen || state.rightOpen);
    shell.dataset.sheetOpen = overlayOpen ? "true" : "false";
    sheetBackdrop.hidden = !overlayOpen;
    renderActions();
    renderRail(rail);
    bus.emit("ui");
  };

  sheetBackdrop.addEventListener("click", closeNarrowPanels);
  root.addEventListener("panel:close", closeNarrowPanels);
  root.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("[data-panel-close]")) {
      closeNarrowPanels();
    }
  });
  attachPanelSwipe(thumbsPanel, closeNarrowPanels);
  attachPanelSwipe(inspectorPanel, closeNarrowPanels);

  let wasNarrow = narrowScreen();
  window.addEventListener("resize", () => {
    const nowNarrow = narrowScreen();
    if (nowNarrow !== wasNarrow) {
      wasNarrow = nowNarrow;
      if (nowNarrow) {
        state.leftOpen = false;
        state.rightOpen = false;
      }
      applyPanels();
    }
  });

  // ----------------------------------------------------------------- rail
  rail.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const dockBtn = target.closest<HTMLElement>("[data-dock]");
    if (dockBtn && !(dockBtn as HTMLButtonElement).disabled) {
      if (dockBtn.dataset.dock === "pages") toggleLeftPanel();
      else if (dockBtn.dataset.dock === "inspector") toggleRightPanel();
      return;
    }

    const toolBtn = target.closest<HTMLElement>("[data-tool]");
    const flyout = target.closest<HTMLElement>("[data-flyout]");
    const insert = target.closest<HTMLElement>("[data-insert]");
    if (flyout && !(flyout as HTMLButtonElement).disabled) {
      openShapeMenu(flyout);
    } else if (insert && !(insert as HTMLButtonElement).disabled) {
      openInsertMenu(insert);
    } else if (toolBtn && !(toolBtn as HTMLButtonElement).disabled) {
      const tool = toolBtn.dataset.tool as ToolId;
      if (toolBtn.hasAttribute("data-shape-trigger") && mobileScreen() && SHAPE_TOOLS.includes(state.tool)) {
        openShapeMenu(toolBtn);
        return;
      }
      if (SHAPE_TOOLS.includes(tool)) {
        lastShape = tool;
      }
      setTool(state.tool === tool && tool !== "select" ? "select" : tool);
    }
  });

  // ------------------------------------------------ mobile selection quickbar
  const renderSelectionBar = () => {
    const selection = selectedOverlay();
    if (!selection) {
      selectionBar.hidden = true;
      selectionBar.innerHTML = "";
      return;
    }
    const { overlay } = selection;
    const hasManyPages = state.pages.length > 1;
    selectionBar.hidden = false;
    selectionBar.innerHTML = `
      ${overlay.type === "text" ? `<button class="sel-btn" data-sel="edit">${icon("edit-text", 16)}<span>Sửa</span></button>` : ""}
      <button class="sel-btn" data-sel="props">${icon("sliders", 16)}<span>Thuộc tính</span></button>
      ${hasManyPages ? `<button class="sel-btn" data-sel="pages">${icon("files", 16)}<span>Nhiều trang</span></button>` : ""}
      <button class="sel-btn" data-sel="duplicate" aria-label="Nhân bản">${icon("copy-plus", 16)}</button>
      <button class="sel-btn danger" data-sel="delete" aria-label="Xóa">${icon("trash", 16)}</button>`;
  };

  selectionBar.addEventListener("click", (event) => {
    const act = (event.target as HTMLElement).closest<HTMLElement>("[data-sel]")?.dataset.sel;
    const selection = selectedOverlay();
    if (!act || !selection) {
      return;
    }
    switch (act) {
      case "edit":
        editSelectedText();
        break;
      case "props":
        state.rightOpen = true;
        if (narrowScreen()) state.leftOpen = false;
        applyPanels();
        break;
      case "pages":
        openApplyPagesDialog(selection.page.id, selection.overlay.id);
        break;
      case "duplicate":
        duplicateOverlay(selection.page.id, selection.overlay.id);
        break;
      case "delete": {
        const remaining = removeOverlay(selection.page.id, selection.overlay.id);
        if (selection.overlay.groupId && remaining) {
          toast(`Đã xóa ở trang này. Vùng còn trên ${remaining} trang khác.`);
        }
        break;
      }
    }
  });

  // -------------------------------------------------------------- welcome
  const renderWelcome = () => {
    const hasDoc = state.pages.length > 0;
    welcome.hidden = hasDoc;
    floatNav.hidden = !hasDoc;
    if (hasDoc) {
      welcome.innerHTML = "";
      return;
    }
    const standalone = isStandalone();
    const installMode = canInstallApp();
    welcome.innerHTML = `
      <div class="welcome-card">
        <div class="welcome-art">${LOGO}</div>
        <h1>Chỉnh sửa PDF thật dễ</h1>
        <p>Chọn tệp từ thiết bị hoặc kéo thả vào đây. Mọi thao tác cơ bản chạy an toàn ngay trên máy của bạn.</p>
        <button class="btn primary large" id="welcome-open">${icon("file-up", 20)} Chọn tệp PDF, Word hoặc ảnh</button>
        <span class="welcome-hint desktop-only-inline">hoặc nhấn <kbd>Ctrl</kbd> + <kbd>O</kbd></span>
        ${
          !standalone
            ? `<div class="pwa-install-card">
                <div class="pwa-install-copy">
                  ${icon("smartphone", 20)}
                  <div>
                    <strong>Dùng như ứng dụng trên điện thoại</strong>
                    <span>Ghim vào Màn hình chính để chạy toàn màn hình &amp; dùng ngoại tuyến</span>
                  </div>
                </div>
                <button class="btn" id="welcome-install">${installMode === "prompt" ? "Cài ứng dụng" : "Hướng dẫn ghim"}</button>
              </div>`
            : ""
        }
        <div class="feature-grid">
          <div class="feature">${icon("edit-text", 20)}<b>Sửa chữ gốc</b><span>Đổi nội dung có sẵn trong PDF</span></div>
          <div class="feature">${icon("signature", 20)}<b>Ký tên &amp; đóng dấu</b><span>Vẽ tay, gõ tên hoặc chọn mẫu</span></div>
          <div class="feature">${icon("eye-off", 20)}<b>Che vĩnh viễn</b><span>Xóa thật thông tin nhạy cảm</span></div>
          <div class="feature">${icon("files", 20)}<b>Gộp &amp; sắp xếp</b><span>Xoay, nhân bản, tách trang</span></div>
          <div class="feature">${icon("droplets", 20)}<b>Dấu chìm &amp; số trang</b><span>Áp dụng cho cả tài liệu</span></div>
          <div class="feature">${icon("lock", 20)}<b>Mật khẩu &amp; nén</b><span>Bảo vệ và giảm dung lượng</span></div>
        </div>
      </div>`;
    welcome.querySelector("#welcome-open")?.addEventListener("click", () => void addFiles());
    welcome.querySelector("#welcome-install")?.addEventListener("click", () => void triggerInstallApp());
  };

  // ------------------------------------------------------------ float nav
  const renderFloatNav = () => {
    const index = state.pages.findIndex((page) => page.id === state.activePageId);
    const total = state.pages.length;
    const input = floatNav.querySelector<HTMLInputElement>("#nav-page");
    if (input && document.activeElement === input) {
      return;
    }
    floatNav.innerHTML = `
      <button class="icon-btn" data-nav="prev" aria-label="Trang trước" data-tip="Trang trước (PgUp)">${icon("chevron-up", 18)}</button>
      <div class="nav-page"><input id="nav-page" type="text" inputmode="numeric" value="${index + 1}" aria-label="Số trang" /> <span>/ ${total}</span></div>
      <button class="icon-btn" data-nav="next" aria-label="Trang sau" data-tip="Trang sau (PgDn)">${icon("chevron-down", 18)}</button>
      <span class="nav-sep"></span>
      <button class="icon-btn" data-nav="zoom-out" aria-label="Thu nhỏ" data-tip="Thu nhỏ (−)">${icon("zoom-out", 18)}</button>
      <button class="zoom-readout" data-nav="zoom-reset" data-tip="Bấm để đổi giữa vừa chiều rộng / 100%">${zoomPercent()}</button>
      <button class="icon-btn" data-nav="zoom-in" aria-label="Phóng to" data-tip="Phóng to (+)">${icon("zoom-in", 18)}</button>
      <span class="nav-sep"></span>
      <button class="icon-btn ${state.zoomMode === "fit-width" ? "on" : ""}" data-nav="fit-width" aria-label="Vừa chiều rộng" data-tip="Vừa chiều rộng (Ctrl+0)">${icon("fit-width", 18)}</button>
      <button class="icon-btn ${state.zoomMode === "fit-page" ? "on" : ""}" data-nav="fit-page" aria-label="Vừa cả trang" data-tip="Vừa cả trang (Ctrl+2)">${icon("fit-page", 18)}</button>`;
  };

  floatNav.addEventListener("click", (event) => {
    const nav = (event.target as HTMLElement).closest<HTMLElement>("[data-nav]")?.dataset.nav;
    const index = state.pages.findIndex((page) => page.id === state.activePageId);
    const go = (delta: number) => {
      const next = state.pages[Math.min(Math.max(index + delta, 0), state.pages.length - 1)];
      if (next) {
        setActivePage(next.id);
        state.selectedPageIds = new Set([next.id]);
        bus.emit("selection");
        requestReveal(next.id);
      }
    };
    switch (nav) {
      case "prev":
        go(-1);
        break;
      case "next":
        go(1);
        break;
      case "zoom-in":
        zoomBy(1.15);
        break;
      case "zoom-out":
        zoomBy(1 / 1.15);
        break;
      case "zoom-reset":
        if (state.zoomMode === "fit-width") setZoomMode("manual", 96 / 72);
        else setZoomMode("fit-width");
        break;
      case "fit-width":
        setZoomMode("fit-width");
        break;
      case "fit-page":
        setZoomMode("fit-page");
        break;
    }
  });
  floatNav.addEventListener("keydown", (event) => {
    const input = event.target as HTMLInputElement;
    if (input.id !== "nav-page") {
      return;
    }
    if (event.key === "Enter") {
      const page = state.pages[Math.min(Math.max(Number.parseInt(input.value, 10) || 1, 1), state.pages.length) - 1];
      if (page) {
        setActivePage(page.id);
        state.selectedPageIds = new Set([page.id]);
        bus.emit("selection");
        requestReveal(page.id);
      }
      input.blur();
    } else if (event.key === "Escape") {
      input.blur();
    }
  });
  floatNav.addEventListener("focusin", (event) => {
    if ((event.target as HTMLElement).id === "nav-page") {
      (event.target as HTMLInputElement).select();
    }
  });
  floatNav.addEventListener("focusout", () => renderFloatNav());

  // ----------------------------------------------------------- busy overlay
  const renderBusy = () => {
    busy.hidden = !state.busy;
    busy.innerHTML = state.busy
      ? `<div class="busy-card"><span class="spinner"></span><span>${escapeHtml(state.busy)}</span></div>`
      : "";
  };

  // --------------------------------------------------------- drag & drop
  let dragDepth = 0;
  const hasFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (hasFiles(event)) {
      dragDepth += 1;
      dropOverlay.hidden = false;
    }
  });
  window.addEventListener("dragleave", (event) => {
    if (hasFiles(event)) {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) {
        dropOverlay.hidden = true;
      }
    }
  });
  window.addEventListener("dragover", (event) => {
    if (hasFiles(event)) {
      event.preventDefault();
    }
  });
  window.addEventListener("drop", (event) => {
    if (!hasFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.some(isSupportedFile)) {
      void importFiles(files);
    } else if (files.length) {
      toast("Chỉ hỗ trợ PDF, Word (.doc/.docx), PNG hoặc JPG.", "error");
    }
  });

  window.addEventListener("beforeunload", (event) => {
    if (state.pages.length && editsSinceOpen() > 0) {
      event.preventDefault();
    }
  });

  // -------------------------------------------------------------- wiring
  initThumbs(thumbsPanel);
  initInspector(inspectorPanel);
  initViewer(root.querySelector("#viewer") as HTMLElement);
  initSearch(stage);
  initShortcuts();

  bus.on("pages", () => {
    renderActions();
    renderTitle();
    renderWelcome();
    renderRail(rail);
    renderFloatNav();
    renderSelectionBar();
  });
  bus.on("doc", () => {
    renderActions();
    renderTitle();
    renderWelcome();
    renderRail(rail);
  });
  bus.on("history", () => {
    renderHistory();
    renderTitle();
  });
  bus.on("tool", () => {
    renderRail(rail);
    renderSelectionBar();
  });
  bus.on("selection", () => {
    renderRail(rail);
    renderSelectionBar();
  });
  bus.on(["active", "zoom"], () => {
    renderFloatNav();
    renderRail(rail);
  });
  bus.on("busy", renderBusy);
  bus.on("search", () => {
    stage.classList.toggle("searching", state.search.open);
  });

  onPwaChange(() => {
    renderActions();
    renderWelcome();
  });

  // Làm sạch tham số URL shortcut sau khi mở từ màn hình chính
  const params = new URLSearchParams(window.location.search);
  if (params.has("source") || params.has("action")) {
    const action = params.get("action");
    window.history.replaceState(null, "", window.location.pathname);
    if (action === "open") {
      toast("Chạm “Chọn tệp PDF, Word hoặc ảnh” để bắt đầu.", "info", 3200);
    }
  }

  applyPanels();
  renderTitle();
  renderHistory();
  renderRail(rail);
  renderWelcome();
  renderFloatNav();
  renderSelectionBar();
  renderBusy();

  void loadFontList();
}
