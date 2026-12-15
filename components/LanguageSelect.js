"use client";
import { Globe2 } from "lucide-react";

export default function LanguageSelect({ value, onChange, label = "Language" }) {
  return (
    <label className="language-select">
      <Globe2 size={16} />
      <select
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next);
          if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("agrisense:language-changed", { detail: { language: next } }));
        }}
        aria-label={label}
      >
        <option value="en">English</option>
        <option value="kn">ಕನ್ನಡ</option>
        <option value="hi">हिन्दी</option>
      </select>
    </label>
  );
}
