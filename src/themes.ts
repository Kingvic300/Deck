// Colour themes from rustyfiles (MIT, (c) 2026 Özer Güzel), mapped onto Deck's tokens.
type Tokens = Record<string, string>;
export type ColorTheme = { name: string; dark?: Tokens; light?: Tokens };

export const COLOR_THEMES: Record<string, ColorTheme> = {
  "carbon": {
    name: "Carbon",
    dark: { "bg": "#171717", "chrome": "#1c1c1c", "surface": "#252525", "raised": "#343434", "hover": "#363636", "line-soft": "#2c2c2c", "line": "#3a3a3a", "line-strong": "#545454", "fg": "#e8e8e8", "fg-2": "#aeaeae", "fg-3": "#828282", "accent": "#a3d96b", "on-accent": "#152605", "bad": "#ff7b72" },
    light: { "bg": "#f8f8f8", "chrome": "#eeeeee", "surface": "#ffffff", "raised": "#f4f4f4", "hover": "#e2e2e2", "line-soft": "#dedede", "line": "#cdcdcd", "line-strong": "#b3b3b3", "fg": "#1f1f1f", "fg-2": "#4f4f4f", "fg-3": "#666666", "accent": "#4b7d1c", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "charcoal": {
    name: "Charcoal",
    dark: { "bg": "#161719", "chrome": "#1b1c1f", "surface": "#232428", "raised": "#333337", "hover": "#353638", "line-soft": "#2b2c2d", "line": "#393a3b", "line-strong": "#535454", "fg": "#e8e6e3", "fg-2": "#b0ada8", "fg-3": "#85827d", "accent": "#f0a64a", "on-accent": "#2a1a05", "bad": "#ff7b72" },
    light: { "bg": "#f8f7f5", "chrome": "#eeece9", "surface": "#ffffff", "raised": "#f4f4f3", "hover": "#e2e1df", "line-soft": "#dfdedc", "line": "#cfcecb", "line-strong": "#b5b4b1", "fg": "#22201d", "fg-2": "#55514b", "fg-3": "#6b665f", "accent": "#a55a00", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "deep-tide": {
    name: "Deep Tide",
    dark: { "bg": "#0b141c", "chrome": "#0e1a24", "surface": "#152633", "raised": "#1d313f", "hover": "#1c2c36", "line-soft": "#192731", "line": "#22343f", "line-strong": "#3f505a", "fg": "#e4eef3", "fg-2": "#a9bfcc", "fg-3": "#7e96a5", "accent": "#3dd6c6", "on-accent": "#04201d", "bad": "#ff7a7a" },
    light: { "bg": "#f4f9fa", "chrome": "#e6f0f2", "surface": "#ffffff", "raised": "#f3f4f5", "hover": "#dde5e6", "line-soft": "#dce6e9", "line": "#ccd9dd", "line-strong": "#b0c0c5", "fg": "#12303a", "fg-2": "#3e5f6b", "fg-3": "#4e6d78", "accent": "#00766c", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "espresso": {
    name: "Espresso",
    dark: { "bg": "#1b1714", "chrome": "#211c19", "surface": "#2b2521", "raised": "#3a3431", "hover": "#393633", "line-soft": "#2f2c29", "line": "#3d3a37", "line-strong": "#585450", "fg": "#efe6de", "fg-2": "#bdafa3", "fg-3": "#8f8277", "accent": "#e08a5a", "on-accent": "#2e1405", "bad": "#ff7b72" },
    light: { "bg": "#fbf8f5", "chrome": "#f2ede8", "surface": "#ffffff", "raised": "#f4f4f3", "hover": "#e6e2df", "line-soft": "#e2dedb", "line": "#d1cdc9", "line-strong": "#b8b3af", "fg": "#2a211b", "fg-2": "#5c4f45", "fg-3": "#73655a", "accent": "#a54d1c", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "fjord": {
    name: "Fjord",
    dark: { "bg": "#222731", "chrome": "#262b35", "surface": "#2f3541", "raised": "#3b414d", "hover": "#3a404a", "line-soft": "#323842", "line": "#3d434d", "line-strong": "#565c66", "fg": "#e6ecf3", "fg-2": "#b2bccb", "fg-3": "#8691a3", "accent": "#8cc4d8", "on-accent": "#0e2730", "bad": "#e5838a" },
    light: { "bg": "#f5f7fa", "chrome": "#e9edf2", "surface": "#ffffff", "raised": "#f4f4f5", "hover": "#e0e2e6", "line-soft": "#dde0e4", "line": "#cdd1d6", "line-strong": "#b4b8be", "fg": "#232a36", "fg-2": "#4a5466", "fg-3": "#5f6a7d", "accent": "#3d7c99", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "glacier": {
    name: "Glacier",
    dark: { "bg": "#0f1318", "chrome": "#14191f", "surface": "#1b222a", "raised": "#242d36", "hover": "#222931", "line-soft": "#1f252c", "line": "#29313a", "line-strong": "#454d56", "fg": "#e6ecf2", "fg-2": "#aab8c6", "fg-3": "#7f8fa0", "accent": "#7faef5", "on-accent": "#0a1a33", "bad": "#ff8a80" },
    light: { "bg": "#f7f9fb", "chrome": "#e9eef3", "surface": "#ffffff", "raised": "#f3f4f4", "hover": "#e0e3e6", "line-soft": "#e0e6eb", "line": "#d1d9e1", "line-strong": "#b5bec6", "fg": "#17232f", "fg-2": "#455768", "fg-3": "#566a7c", "accent": "#1f5fbf", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "graphite": {
    name: "Graphite",
    dark: { "bg": "#1a1c1f", "chrome": "#202226", "surface": "#2a2c31", "raised": "#393b40", "hover": "#393a3d", "line-soft": "#2e3033", "line": "#3c3e40", "line-strong": "#56585a", "fg": "#e6e8eb", "fg-2": "#adb2b8", "fg-3": "#80858c", "accent": "#7cc4b8", "on-accent": "#0b2621", "bad": "#ff7b72" },
    light: { "bg": "#f7f8f9", "chrome": "#eceef0", "surface": "#ffffff", "raised": "#f3f4f4", "hover": "#e1e2e3", "line-soft": "#dddee0", "line": "#cbcdcf", "line-strong": "#b1b3b6", "fg": "#1d2125", "fg-2": "#4b5259", "fg-3": "#61686f", "accent": "#2b7a6e", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "ink": {
    name: "Ink",
    dark: { "bg": "#0e1117", "chrome": "#12151c", "surface": "#1a1f29", "raised": "#232a38", "hover": "#212736", "line-soft": "#1b1f2c", "line": "#23293a", "line-strong": "#404656", "fg": "#e3e8f2", "fg-2": "#a6b0c3", "fg-3": "#7a859a", "accent": "#6e9bff", "on-accent": "#06122e", "bad": "#ff7a85" },
    light: { "bg": "#f7f8fb", "chrome": "#eceff5", "surface": "#ffffff", "raised": "#f3f3f4", "hover": "#e0e1e5", "line-soft": "#dddfe6", "line": "#cbcfd8", "line-strong": "#b0b4bd", "fg": "#141a26", "fg-2": "#445069", "fg-3": "#5a6680", "accent": "#2d5bd7", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "obsidian": {
    name: "Obsidian",
    dark: { "bg": "#111016", "chrome": "#15141b", "surface": "#1e1c26", "raised": "#2e2c35", "hover": "#313035", "line-soft": "#26262b", "line": "#343439", "line-strong": "#4f4f54", "fg": "#e8e6f0", "fg-2": "#afabbf", "fg-3": "#827e93", "accent": "#9d7cff", "on-accent": "#170c3a", "bad": "#ff7b72" },
    light: { "bg": "#f8f7fb", "chrome": "#edecf3", "surface": "#ffffff", "raised": "#f3f3f4", "hover": "#e2e0e5", "line-soft": "#dedde1", "line": "#cccbd0", "line-strong": "#b2b0b6", "fg": "#1c1a26", "fg-2": "#4d4a5e", "fg-3": "#636075", "accent": "#5a3fd1", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "onyx": {
    name: "Onyx",
    dark: { "bg": "#141315", "chrome": "#19181a", "surface": "#222024", "raised": "#323033", "hover": "#333234", "line-soft": "#29282a", "line": "#373638", "line-strong": "#525151", "fg": "#ede8e0", "fg-2": "#b6afa5", "fg-3": "#887f75", "accent": "#e3b964", "on-accent": "#2a1f05", "bad": "#ff7b72" },
    light: { "bg": "#faf8f5", "chrome": "#f0ede8", "surface": "#ffffff", "raised": "#f4f4f3", "hover": "#e4e2df", "line-soft": "#e0dedb", "line": "#cfcdc9", "line-strong": "#b5b3af", "fg": "#24201b", "fg-2": "#56504a", "fg-3": "#6c655d", "accent": "#94680f", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "paper": {
    name: "Paper",
    dark: { "bg": "#1c1915", "chrome": "#221e19", "surface": "#2c2721", "raised": "#3a342d", "hover": "#39342d", "line-soft": "#2f2b25", "line": "#3c3730", "line-strong": "#575149", "fg": "#ede5d8", "fg-2": "#bdb2a2", "fg-3": "#8f8576", "accent": "#e2865c", "on-accent": "#2b1206", "bad": "#ff7b6b" },
    light: { "bg": "#fbf9f4", "chrome": "#f3efe7", "surface": "#fffefb", "raised": "#f4f3f0", "hover": "#e6e3de", "line-soft": "#e4e1db", "line": "#d5d1ca", "line-strong": "#bbb7b0", "fg": "#2b241b", "fg-2": "#5c5246", "fg-3": "#73685a", "accent": "#b4532a", "on-accent": "#ffffff", "bad": "#a8231b" },
  },
  "sage": {
    name: "Sage",
    dark: { "bg": "#151a17", "chrome": "#1a201c", "surface": "#232b25", "raised": "#2f3831", "hover": "#2e3530", "line-soft": "#262d28", "line": "#313933", "line-strong": "#4c544e", "fg": "#e4ede6", "fg-2": "#abbbae", "fg-3": "#7f9183", "accent": "#6fcf97", "on-accent": "#06241a", "bad": "#ff7a7a" },
    light: { "bg": "#f7f9f6", "chrome": "#ecf0eb", "surface": "#ffffff", "raised": "#f3f4f4", "hover": "#e1e4e0", "line-soft": "#dde2dd", "line": "#ccd2cc", "line-strong": "#b1b9b2", "fg": "#1b2a1e", "fg-2": "#475a4a", "fg-3": "#5c6f5f", "accent": "#2f7d4f", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "smoke": {
    name: "Smoke",
    dark: { "bg": "#202024", "chrome": "#26262a", "surface": "#303035", "raised": "#3f3f43", "hover": "#3e3e41", "line-soft": "#343438", "line": "#414145", "line-strong": "#5a5a5f", "fg": "#ebeaf0", "fg-2": "#b4b2bd", "fg-3": "#87858f", "accent": "#b4a2ff", "on-accent": "#1c1238", "bad": "#ff7b72" },
    light: { "bg": "#f8f8fb", "chrome": "#eeedf2", "surface": "#ffffff", "raised": "#f4f4f4", "hover": "#e2e2e6", "line-soft": "#dedee2", "line": "#cdcdd1", "line-strong": "#b3b3b8", "fg": "#211f29", "fg-2": "#504d5c", "fg-3": "#666373", "accent": "#5b45c4", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "storm": {
    name: "Storm",
    dark: { "bg": "#191c21", "chrome": "#1e2228", "surface": "#272c33", "raised": "#363b41", "hover": "#383a3f", "line-soft": "#2d3035", "line": "#3b3e42", "line-strong": "#54585c", "fg": "#e5e9ee", "fg-2": "#abb3be", "fg-3": "#7f8893", "accent": "#6cb8f0", "on-accent": "#06223a", "bad": "#ff7b72" },
    light: { "bg": "#f6f8fa", "chrome": "#ebeef2", "surface": "#ffffff", "raised": "#f3f4f4", "hover": "#e0e2e5", "line-soft": "#dcdee1", "line": "#cacdd0", "line-strong": "#b0b3b7", "fg": "#1b2129", "fg-2": "#49525e", "fg-3": "#5e6874", "accent": "#1f6fae", "on-accent": "#ffffff", "bad": "#b3261e" },
  },
  "vampire": {
    name: "Vampire",
    dark: { "bg": "#19151f", "chrome": "#1e1a24", "surface": "#29232f", "raised": "#362f3e", "hover": "#342d3d", "line-soft": "#2c2533", "line": "#383040", "line-strong": "#544c5b", "fg": "#f2ecf5", "fg-2": "#bfb2c8", "fg-3": "#91849c", "accent": "#ff5c8a", "on-accent": "#2e0614", "bad": "#ff6b6b" },
    light: { "bg": "#fcf8fa", "chrome": "#f5eef2", "surface": "#ffffff", "raised": "#f4f3f4", "hover": "#e7e1e4", "line-soft": "#e6dee3", "line": "#d8ccd3", "line-strong": "#beb1b8", "fg": "#2a1621", "fg-2": "#5e4352", "fg-3": "#765a69", "accent": "#c2185b", "on-accent": "#ffffff", "bad": "#a8231b" },
  },
};
