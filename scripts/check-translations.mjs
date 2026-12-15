import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../lib/i18n.js", import.meta.url), "utf8");
const sandbox = {};
const executable = source
  .replace(/^\uFEFF?\s*export const translations =/, "globalThis.translations =")
  .replace(/^export function farmDisplayValue/m, "globalThis.farmDisplayValue = function farmDisplayValue");
if (executable === source) throw new Error("Could not read the translation catalog.");
runInNewContext(
  executable,
  sandbox
);

const translations = sandbox.translations;
const englishKeys = Object.keys(translations.en);
const failures = [];
const mojibake = /(?:\u00c3[\u0080-\u00bf]|\u00c2[\u0080-\u00bf]|\u00e2\u20ac|\u00e0(?:\u00b2|\u00a4)|&#x[0-9a-f]+;)/iu;

for (const language of ["hi", "kn"]) {
  const missing = englishKeys.filter((key) => !translations[language]?.[key]?.trim());
  if (missing.length) failures.push(`${language} is missing: ${missing.join(", ")}`);
  const corrupted = Object.entries(translations[language] || {})
    .filter(([, value]) => typeof value !== "string" || mojibake.test(value))
    .map(([key]) => key);
  if (corrupted.length) failures.push(`${language} has invalid or corrupted text: ${corrupted.join(", ")}`);
}

const invalidEnglish = Object.entries(translations.en)
  .filter(([, value]) => typeof value !== "string" || mojibake.test(value))
  .map(([key]) => key);
if (invalidEnglish.length) failures.push(`en has invalid or corrupted text: ${invalidEnglish.join(", ")}`);

for (const language of ["hi", "kn"]) {
  for (const value of ["rice", "wheat", "tomato", "sandy_loam", "clay_loam", "drip", "sprinkler", "vegetative", "acre", "gunta"]) {
    if (sandbox.farmDisplayValue(value, language) === value) {
      failures.push(`${language} has no display translation for farm value '${value}'.`);
    }
  }
}

if (failures.length) throw new Error(failures.join("\n"));

console.log(`Hindi and Kannada catalogs contain all ${englishKeys.length} English keys.`);
