import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "./i18n";
import { currentMonth, shiftMonth } from "./data";
import { AlertCircle, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";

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

type BackLayer = () => boolean;
const backLayers: BackLayer[] = [];

export function registerBackLayer(handler: BackLayer): () => void {
  backLayers.push(handler);
  return () => {
    const idx = backLayers.lastIndexOf(handler);
    if (idx !== -1) backLayers.splice(idx, 1);
  };
}

export function dismissTopBackLayer(): boolean {
  for (let i = backLayers.length - 1; i >= 0; i -= 1) {
    if (backLayers[i]!()) return true;
  }
  return false;
}

export function Modal({
  title,
  children,
  close,
  size = "default",
  className,
  preventBackdropClose = false,
  preventBackClose = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  size?: "default" | "wide";
  className?: string;
  preventBackdropClose?: boolean;
  preventBackClose?: boolean;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerDownOnBackdrop = useRef(false);
  const closeRef = useRef(close);
  const preventBackRef = useRef(preventBackClose);
  closeRef.current = close;
  preventBackRef.current = preventBackClose;

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    lockPageScroll();
    const unregisterBack = registerBackLayer(() => {
      if (!preventBackRef.current) closeRef.current();
      return true;
    });

    const vv = window.visualViewport;
    const syncViewport = () => {
      if (!vv) return;
      el.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    };
    syncViewport();
    vv?.addEventListener("resize", syncViewport);

    return () => {
      unregisterBack();
      vv?.removeEventListener("resize", syncViewport);
      unlockPageScroll();
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={[size === "wide" ? "modal-dialog modal-wide" : "modal-dialog", className]
        .filter(Boolean)
        .join(" ")}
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
  const alertRef = useRef<HTMLDivElement>(null);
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
          setInvalid(field instanceof HTMLTextAreaElement ? undefined : field);
          field.focus({ preventScroll: true });
          const reveal = () => {
            field.scrollIntoView({ block: "center", behavior: "smooth" });
          };
          requestAnimationFrame(reveal);
          window.setTimeout(reveal, 280);
        }
      }}
    >
      {invalid && (
        <div ref={alertRef} className="alert form-invalid-alert" role="alert">
          <AlertCircle size={17} />
          {message(invalid)}
        </div>
      )}
      {children}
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
    const unregisterBack = registerBackLayer(() => {
      setOpen(false);
      return true;
    });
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
      unregisterBack();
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

export type SelectOption = {
  value: string;
  label: string;
  meta?: string;
  group?: string;
  disabled?: boolean;
};

export function Select({
  value,
  defaultValue,
  onChange,
  options,
  name,
  required,
  disabled,
  ariaLabel,
  placeholder,
  variant = "default",
  align = "left",
  className = "",
}: {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  options: SelectOption[];
  name?: string;
  required?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  variant?: "default" | "hero" | "compact" | "subtle";
  align?: "left" | "right";
  className?: string;
}) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState(
    () => defaultValue ?? options.find((o) => !o.disabled)?.value ?? "",
  );
  const currentValue = isControlled ? value : internalValue;

  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === currentValue);
  const displayLabel = selected?.label ?? placeholder ?? options[0]?.label ?? "";
  const displayMeta = selected?.meta;

  function choose(next: string) {
    if (!isControlled) setInternalValue(next);
    onChange?.(next);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function positionMenu() {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const hasMeta = options.some((o) => Boolean(o.meta));
    const minW =
      variant === "compact"
        ? hasMeta
          ? 228
          : 132
        : variant === "hero"
          ? 290
          : variant === "subtle"
            ? 228
            : 180;
    const width = Math.min(vw - 24, Math.max(rect.width, minW));
    const rawLeft = align === "right" ? rect.right - width : rect.left;
    const left = Math.max(12, Math.min(rawLeft, vw - width - 12));
    const mobileNavPad = vw <= 860 ? 78 : 16;
    const spaceBelow = vh - rect.bottom - mobileNavPad;
    const spaceAbove = rect.top - 16;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;

    if (openUp) {
      setMenuStyle({
        position: "fixed",
        left,
        bottom: vh - rect.top + 6,
        width,
        maxHeight: Math.max(120, Math.min(280, spaceAbove - 8)),
      });
    } else {
      setMenuStyle({
        position: "fixed",
        left,
        top: rect.bottom + 6,
        width,
        maxHeight: Math.max(120, Math.min(280, spaceBelow - 8)),
      });
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    setPortalTarget(triggerRef.current?.closest("dialog") ?? document.body);
    positionMenu();
    requestAnimationFrame(() => {
      const activeEl = menuRef.current?.querySelector<HTMLElement>("[aria-selected='true']");
      activeEl?.scrollIntoView({ block: "nearest" });
    });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const unregisterBack = registerBackLayer(() => {
      setOpen(false);
      return true;
    });
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const enabled = options.filter((o) => !o.disabled);
        if (enabled.length === 0) return;
        const idx = enabled.findIndex((o) => o.value === currentValue);
        const nextIdx =
          e.key === "ArrowDown"
            ? (idx + 1) % enabled.length
            : (idx - 1 + enabled.length) % enabled.length;
        choose(enabled[nextIdx]!.value);
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      positionMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      unregisterBack();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, currentValue, options]);

  // Group contiguous or named groups while preserving option order
  const renderedItems: ReactNode[] = [];
  let lastGroup: string | undefined;
  options.forEach((opt, idx) => {
    if (opt.group && opt.group !== lastGroup) {
      lastGroup = opt.group;
      renderedItems.push(
        <div key={`g:${opt.group}:${idx}`} className="topaz-select-group" role="presentation">
          {opt.group}
        </div>,
      );
    }
    const isSelected = opt.value === currentValue;
    renderedItems.push(
      <button
        key={`${opt.value}:${idx}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        disabled={opt.disabled}
        className={isSelected ? "topaz-select-option is-selected" : "topaz-select-option"}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!opt.disabled) choose(opt.value);
        }}
      >
        <span className="topaz-select-opt-label">{opt.label}</span>
        {opt.meta && <span className="topaz-select-opt-meta">{opt.meta}</span>}
        <span className="topaz-select-opt-check" aria-hidden="true">
          {isSelected && <Check size={14} />}
        </span>
      </button>,
    );
  });

  return (
    <div
      ref={wrapRef}
      className={`topaz-select is-${variant}${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}
    >
      {name && !required && <input type="hidden" name={name} value={currentValue} />}
      {required && (
        <input
          className="sr-select-required"
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          required
          value={currentValue}
          onChange={() => {}}
        />
      )}
      <button
        ref={triggerRef}
        type="button"
        className="topaz-select-trigger"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!disabled) setOpen((v) => !v);
        }}
      >
        <span className="topaz-select-value">
          <span className="topaz-select-text">{displayLabel}</span>
          {displayMeta && variant === "hero" && (
            <span className="topaz-select-trigger-meta">{displayMeta}</span>
          )}
        </span>
        <ChevronDown size={14} className="topaz-select-chevron" aria-hidden="true" />
      </button>

      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={menuRef}
            className={`topaz-select-menu is-${variant}`}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {renderedItems}
          </div>,
          portalTarget,
        )}
    </div>
  );
}
