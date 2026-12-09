import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

if (typeof HTMLDialogElement !== "undefined") {
  const needsDialogPolyfill = typeof HTMLDialogElement.prototype.showModal !== "function";

  if (needsDialogPolyfill) {
    Object.defineProperty(HTMLDialogElement.prototype, "open", {
      configurable: true,
      get(this: HTMLDialogElement) {
        return this.hasAttribute("open");
      },
      set(this: HTMLDialogElement, value: boolean) {
        if (value) {
          this.setAttribute("open", "");
        } else {
          this.removeAttribute("open");
        }
      },
    });

    if (!("returnValue" in HTMLDialogElement.prototype)) {
      const returnValues = new WeakMap<HTMLDialogElement, string>();
      Object.defineProperty(HTMLDialogElement.prototype, "returnValue", {
        configurable: true,
        get(this: HTMLDialogElement) {
          return returnValues.get(this) ?? "";
        },
        set(this: HTMLDialogElement, value: string) {
          returnValues.set(this, String(value));
        },
      });
    }

    HTMLDialogElement.prototype.show = function show(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };

    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      if (this.hasAttribute("open")) {
        throw new DOMException("The element already has an 'open' attribute.", "InvalidStateError");
      }
      this.setAttribute("open", "");
    };

    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement, returnValue?: string) {
      if (!this.hasAttribute("open")) {
        return;
      }
      if (returnValue !== undefined) {
        this.returnValue = returnValue;
      }
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close", { bubbles: false, cancelable: false }));
    };

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") {
        return;
      }
      const openDialogs = Array.from(document.querySelectorAll("dialog[open]")) as HTMLDialogElement[];
      const topDialog = openDialogs[openDialogs.length - 1];
      if (!topDialog) {
        return;
      }
      const cancelEvent = new Event("cancel", { bubbles: false, cancelable: true });
      const shouldClose = topDialog.dispatchEvent(cancelEvent);
      if (shouldClose && topDialog.getAttribute("closedby") !== "none") {
        topDialog.close();
      }
    });
  }
}
