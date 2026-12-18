// Keeps the accent the user picks readable: measured with the WCAG contrast formula.

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The accent, moved toward black (light theme) or white (dark theme) until text in that color
 *  reaches 4.5:1 on `bg`, and the ink that reads best on top of it. */
export function readableAccent(accent: string, bg: string, dark: boolean): { accent: string; ink: string } {
  let out = /^#[0-9a-f]{6}$/i.test(accent) ? accent : "#3cc8dc";
  for (let i = 0; i < 40 && contrast(out, bg) < 4.5; i++) out = toHex(channels(out).map((v) => (dark ? v + (255 - v) * 0.06 : v * 0.94)));
  const ink = contrast(out, "#ffffff") >= contrast(out, "#0b0b0c") ? "#ffffff" : "#0b0b0c";
  return { accent: out, ink };
}
