import { icon } from "./icons";
import { applyOverlayToPages, resolvePageScope } from "./ops";
import { TYPE_INFO } from "./overlayRender";
import { getPage, groupMembers, pageDims, pageNumber, selectedPageIdsInOrder, state } from "./state";
import type { PageScopeMode } from "./types";
import { openModal, toast } from "./ui";
import { formatPageRange } from "./util";

export const redactScopeWarning =
  "Xóa thật trên nhiều trang: nội dung dưới vùng sẽ bị xóa vĩnh viễn trên tất cả các trang này khi xuất.";

export function openApplyPagesDialog(pageId: string, id: string) {
  const page = getPage(pageId);
  const overlay = page?.overlays.find((item) => item.id === id);
  if (!page || !overlay) {
    return;
  }

  const pageCount = state.pages.length;
  if (pageCount < 2) {
    toast("Tài liệu chỉ có 1 trang.", "info");
    return;
  }

  const number = pageNumber(pageId);
  const selectedCount = selectedPageIdsInOrder().length;
  const members = overlay.groupId ? groupMembers(overlay.groupId) : [];
  const initialMode = members.length ? "custom" : "all";
  const radio = (mode: PageScopeMode, disabled = false) =>
    `<input type="radio" name="apply-scope" value="${mode}" ${mode === initialMode ? "checked data-autofocus" : ""} ${disabled ? "disabled" : ""} />`;

  openModal({
    title: `Áp dụng “${TYPE_INFO[overlay.type].label}” cho nhiều trang`,
    subtitle: `Đang chọn trên trang ${number}`,
    width: 480,
    body: `
      <div class="field">
        <span class="field-label">Phạm vi trang</span>
        <div class="scope-list" role="radiogroup" aria-label="Phạm vi trang">
          <label class="scope-item">${radio("all")}<span>Tất cả <b>${pageCount}</b> trang</span></label>
          <div class="scope-item scope-range">
            <label>${radio("range")}<span>Từ trang</span></label>
            <input type="number" min="1" max="${pageCount}" value="1" id="apply-from" data-scope-input="range" aria-label="Từ trang" />
            <span>đến trang</span>
            <input type="number" min="1" max="${pageCount}" value="${pageCount}" id="apply-to" data-scope-input="range" aria-label="Đến trang" />
          </div>
          <label class="scope-item">${radio("odd")}<span>Trang lẻ</span></label>
          <label class="scope-item">${radio("even")}<span>Trang chẵn</span></label>
          <label class="scope-item ${selectedCount ? "" : "disabled"}">${radio("selected", !selectedCount)}<span>Trang đang chọn (${selectedCount})</span></label>
          <div class="scope-item">
            <label>${radio("custom")}<span>Tùy chọn</span></label>
            <input type="text" id="apply-range" data-scope-input="custom" aria-label="Phạm vi tùy chọn" placeholder="VD: 1-3, 5, 8-" value="${formatPageRange(members.map(({ index }) => index))}" />
          </div>
        </div>
        <p class="field-error" id="apply-error" aria-live="polite" hidden></p>
      </div>
      <p class="hint" id="apply-preview" aria-live="polite"></p>
      <p class="callout warn" id="apply-size-warning" hidden>${icon("alert", 16)}<span></span></p>
      ${members.length ? `<p class="modal-text">Hiện có trên <b>${members.length}</b> trang. Áp dụng lại sẽ gỡ vùng khỏi các trang ngoài phạm vi mới.</p>` : ""}
      ${overlay.type === "redact" ? `<p class="callout warn">${icon("shield", 16)}<span>${redactScopeWarning}</span></p>` : ""}
    `,
    footer: `
      <button class="btn" data-close>Hủy</button>
      <button class="btn primary" id="apply-go">Áp dụng</button>`,
    onMount: ({ el, close }) => {
      const from = el.querySelector<HTMLInputElement>("#apply-from")!;
      const to = el.querySelector<HTMLInputElement>("#apply-to")!;
      const text = el.querySelector<HTMLInputElement>("#apply-range")!;
      const error = el.querySelector<HTMLElement>("#apply-error")!;
      const preview = el.querySelector<HTMLElement>("#apply-preview")!;
      const warning = el.querySelector<HTMLElement>("#apply-size-warning")!;
      const warningText = warning.querySelector("span")!;
      const source = pageDims(page);

      const refresh = () => {
        const mode = el.querySelector<HTMLInputElement>("input[name=apply-scope]:checked")!.value as PageScopeMode;
        const ids = resolvePageScope({ mode, from: from.valueAsNumber, to: to.valueAsNumber, text: text.value });
        error.hidden = Boolean(ids);
        preview.hidden = !ids;
        warning.hidden = true;
        if (!ids) {
          error.textContent = `Phạm vi không hợp lệ (1–${state.pages.length}).`;
          return null;
        }

        const targets = new Set(ids);
        targets.delete(pageId);
        preview.innerHTML = `Sẽ áp dụng trên <b>${targets.size}</b> trang khác (trang ${number} giữ nguyên).`;
        const different = state.pages.filter((item) => {
          if (!targets.has(item.id)) {
            return false;
          }
          const dims = pageDims(item);
          return Math.abs(dims.w - source.w) > 1 || Math.abs(dims.h - source.h) > 1
            || Math.abs((dims.w / dims.h) / (source.w / source.h) - 1) > 0.01;
        }).length;
        warning.hidden = !different;
        warningText.textContent = `Có ${different} trang khác kích thước/hướng — vùng được co giãn theo tỉ lệ trang.`;
        return ids;
      };

      const submit = () => {
        const ids = refresh();
        if (!ids) {
          return;
        }
        const result = applyOverlayToPages(pageId, id, ids);
        if (result?.total === 1 && !result.added && !result.updated && !result.removed) {
          toast("Phạm vi không có trang nào khác — không có thay đổi.", "info");
        } else if (result) {
          toast(`Đã áp dụng trên ${result.total} trang${result.removed ? ` · gỡ khỏi ${result.removed} trang` : ""}`, "success");
        }
        close();
      };

      el.addEventListener("input", (event) => {
        const mode = (event.target as HTMLInputElement).dataset.scopeInput;
        if (mode) {
          el.querySelector<HTMLInputElement>(`input[name=apply-scope][value=${mode}]`)!.checked = true;
          refresh();
        }
      });
      el.addEventListener("change", (event) => {
        if ((event.target as HTMLInputElement).name === "apply-scope") {
          refresh();
        }
      });
      el.querySelector("#apply-go")?.addEventListener("click", submit);
      el.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.isComposing && !(event.target as HTMLElement).closest("[data-close]")) {
          event.preventDefault();
          submit();
        }
      });
      refresh();
    },
  });
}
