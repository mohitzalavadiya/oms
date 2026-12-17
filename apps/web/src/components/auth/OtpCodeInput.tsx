"use client";

import { useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

interface OtpCodeInputProps {
  value: string;
  onChange: (nextValue: string) => void;
  length?: number;
  disabled?: boolean;
  error?: boolean;
  idPrefix?: string;
  ariaLabel?: string;
}

export function OtpCodeInput({
  value,
  onChange,
  length = 6,
  disabled = false,
  error = false,
  idPrefix = "otp-digit",
  ariaLabel = "6-digit verification code",
}: OtpCodeInputProps) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length }, (_, i) => value[i] ?? "");

  const updateAt = (index: number, char: string) => {
    const clean = char.replace(/\D/g, "");
    if (!clean) {
      const next = digits.map((d, idx) => (idx === index ? "" : d)).join("");
      onChange(next);
      return;
    }
    const nextDigits = [...digits];
    for (let offset = 0; offset < clean.length && index + offset < length; offset += 1) {
      nextDigits[index + offset] = clean[offset];
    }
    onChange(nextDigits.join(""));
    const nextFocus = Math.min(index + clean.length, length - 1);
    inputRefs.current[nextFocus]?.focus();
  };

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      if (digits[index]) {
        const next = digits.map((d, idx) => (idx === index ? "" : d)).join("");
        onChange(next);
      } else if (index > 0) {
        const next = digits.map((d, idx) => (idx === index - 1 ? "" : d)).join("");
        onChange(next);
        inputRefs.current[index - 1]?.focus();
      }
      e.preventDefault();
    } else if (e.key === "ArrowLeft" && index > 0) {
      inputRefs.current[index - 1]?.focus();
      e.preventDefault();
    } else if (e.key === "ArrowRight" && index < length - 1) {
      inputRefs.current[index + 1]?.focus();
      e.preventDefault();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, length);
    if (!pasted) return;
    e.preventDefault();
    onChange(pasted);
    const focusIdx = Math.min(pasted.length, length - 1);
    inputRefs.current[focusIdx]?.focus();
  };

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="flex items-center justify-between gap-2 sm:gap-3"
    >
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            inputRefs.current[index] = el;
          }}
          id={`${idPrefix}-${index}`}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          maxLength={length}
          disabled={disabled}
          value={digit}
          aria-label={`Digit ${index + 1} of ${length}`}
          onChange={(e) => updateAt(index, e.target.value)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          onPaste={handlePaste}
          className={cn(
            "h-12 w-11 sm:h-13 sm:w-12 rounded-xl border bg-white text-center font-mono text-lg font-bold text-[#0F172A] shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-[#4F46E5] focus:border-[#4F46E5] disabled:opacity-50",
            error ? "border-rose-400 focus:ring-rose-500" : "border-slate-300"
          )}
        />
      ))}
    </div>
  );
}
