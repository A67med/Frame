import { useEffect } from "react";
import { consumeBack, pushBackHandler } from "@/lib/back-intercept";

/**
 * Lets Escape and controller Back close a dialog. Menus opened inside it
 * register later, so they close first and the dialog stays.
 */
export function useModalBack(isOpen: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!isOpen) return;
    const remove = pushBackHandler(() => {
      onClose();
      return true;
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      consumeBack();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      remove();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [isOpen, onClose]);
}
