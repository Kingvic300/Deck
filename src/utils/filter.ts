// Text matching shared by every filter field: ignores case, accents and surrounding spaces, and
// matches when every typed word is found somewhere, in any order and in any of the fields.

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function matcher(query: string): (...fields: (string | number | null | undefined)[]) => boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return () => true;
  return (...fields) => {
    const text = fold(fields.filter((f) => f != null).join("\n"));
    return words.every((w) => text.includes(w));
  };
}
