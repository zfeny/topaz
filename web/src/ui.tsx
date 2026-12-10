import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { AlertCircle, CalendarDays, X } from "lucide-react";

export function Alert({ children }: { children: string }) {
  const { errorText } = useI18n();
  return (
    <div className="alert" role="alert">
      <AlertCircle size={17} />
      <span>{errorText(children)}</span>
    </div>
  );
}
export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    const el = dialog.current!;
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} aria-label={title}>
      <div className="section-heading">
        <h2>{title}</h2>
        <button className="icon-btn" aria-label={t("Close dialog")} onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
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
          (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) &&
          field === event.currentTarget.querySelector(":invalid")
        ) {
          field.focus();
          setInvalid(field);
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
}: {
  month: string;
  setMonth: (value: string) => void;
  label: string;
}) {
  const { locale } = useI18n();
  return (
    <label className="month-picker">
      <CalendarDays size={15} />
      {new Date(month + "-01T12:00:00Z").toLocaleDateString(locale, {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })}
      <input
        aria-label={label}
        type="month"
        value={month}
        onChange={(e) => {
          if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value);
        }}
      />
    </label>
  );
}
