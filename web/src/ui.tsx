import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { currentMonth, shiftMonth } from "./data";
import { AlertCircle, CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";

export function Alert({ children }: { children: string }) {
  const { errorText } = useI18n();
  return (
    <div className="alert" role="alert">
      <AlertCircle size={17} />
      <span>{errorText(children)}</span>
    </div>
  );
}

let openModalCount = 0;
function lockPageScroll() {
  openModalCount += 1;
  if (openModalCount === 1) {
    document.documentElement.classList.add("modal-open");
  }
}
function unlockPageScroll() {
  openModalCount = Math.max(0, openModalCount - 1);
  if (openModalCount === 0) {
    document.documentElement.classList.remove("modal-open");
  }
}

export function Modal({
  title,
  children,
  close,
  size = "default",
  preventBackdropClose = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  size?: "default" | "wide";
  preventBackdropClose?: boolean;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerDownOnBackdrop = useRef(false);

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    lockPageScroll();

    const vv = window.visualViewport;
    const syncViewport = () => {
      if (!vv) return;
      el.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    };
    syncViewport();
    vv?.addEventListener("resize", syncViewport);

    return () => {
      vv?.removeEventListener("resize", syncViewport);
      unlockPageScroll();
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={size === "wide" ? "modal-dialog modal-wide" : "modal-dialog"}
      onCancel={(e) => {
        if (preventBackdropClose) {
          e.preventDefault();
          return;
        }
        close();
      }}
      onPointerDown={(e) => {
        pointerDownOnBackdrop.current = e.target === dialog.current;
      }}
      onClick={(e) => {
        if (pointerDownOnBackdrop.current && e.target === dialog.current && !preventBackdropClose) {
          close();
        }
        pointerDownOnBackdrop.current = false;
      }}
      aria-label={title}
    >
      <div className="modal-sheet">
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label={t("Close dialog")} onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </dialog>
  );
}

// Keep native constraints while presenting the first invalid field in the app’s selected language.
export function Form({ children, ...props }: ComponentProps<"form">) {
  const { t } = useI18n();
  const [invalid, setInvalid] = useState<HTMLInputElement | HTMLSelectElement>();
  function message(field: HTMLInputElement | HTMLSelectElement) {
    if (field.validity.badInput) return t("Enter a valid value.");
    if (field.validity.valueMissing) return t("Please fill in this field.");
    if (field instanceof HTMLInputElement) {
      if (field.validity.rangeUnderflow) return t("Minimum value: {value}", field.min);
      if (field.validity.rangeOverflow) return t("Maximum value: {value}", field.max);
      if (field.validity.stepMismatch) return t("Use increments of {value}.", field.step);
    }
    return t("Enter a valid value.");
  }
  return (
    <form
      {...props}
      onInput={() => setInvalid(undefined)}
      onInvalid={(event) => {
        event.preventDefault();
        const field = event.target;
        if (
          (field instanceof HTMLInputElement ||
            field instanceof HTMLSelectElement ||
            field instanceof HTMLTextAreaElement) &&
          field === event.currentTarget.querySelector("input:invalid, select:invalid, textarea:invalid")
        ) {
          field.focus();
          setInvalid(field instanceof HTMLTextAreaElement ? undefined : field);
        }
      }}
    >
      {children}
      {invalid && (
        <div className="alert" role="alert">
          <AlertCircle size={17} />
          {message(invalid)}
        </div>
      )}
    </form>
  );
}

export function MonthPicker({
  month,
  setMonth,
  label,
  compact = false,
}: {
  month: string;
  setMonth: (value: string) => void;
  label: string;
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [panelYear, setPanelYear] = useState(() => Number(month.slice(0, 4)));
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPanelYear(Number(month.slice(0, 4)));
  }, [month]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const monthText = new Date(month + "-01T12:00:00Z").toLocaleDateString(locale, {
    month: compact ? "short" : "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const shortMonthFmt = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const nowMonth = currentMonth();

  return (
    <div className="month-stepper" ref={wrapRef} role="group" aria-label={label}>
      <button
        type="button"
        className="month-step-btn"
        aria-label={t("Previous month")}
        onClick={() => setMonth(shiftMonth(month, -1))}
      >
        <ChevronLeft size={15} />
      </button>
      <button
        type="button"
        className="month-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <CalendarDays size={14} />
        <span>{monthText}</span>
      </button>
      <button
        type="button"
        className="month-step-btn"
        aria-label={t("Next month")}
        onClick={() => setMonth(shiftMonth(month, 1))}
      >
        <ChevronRight size={15} />
      </button>
      {open && (
        <div className="month-popover" role="dialog" aria-label={label}>
          <div className="month-popover-head">
            <button
              type="button"
              className="icon-btn"
              aria-label={t("Previous year")}
              onClick={() => setPanelYear((y) => y - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <strong>{panelYear}</strong>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("Next year")}
              onClick={() => setPanelYear((y) => y + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <div className="month-popover-grid">
            {Array.from({ length: 12 }, (_, idx) => {
              const ym = `${String(panelYear).padStart(4, "0")}-${String(idx + 1).padStart(2, "0")}`;
              const labelStr = shortMonthFmt.format(new Date(Date.UTC(panelYear, idx, 1, 12)));
              return (
                <button
                  key={ym}
                  type="button"
                  className={ym === nowMonth ? "month-cell is-today" : "month-cell"}
                  aria-pressed={ym === month}
                  onClick={() => {
                    setMonth(ym);
                    setOpen(false);
                  }}
                >
                  {labelStr}
                </button>
              );
            })}
          </div>
          {month !== nowMonth && (
            <button
              type="button"
              className="text-btn month-today-btn"
              onClick={() => {
                setMonth(nowMonth);
                setOpen(false);
              }}
            >
              {t("Back to this month")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
