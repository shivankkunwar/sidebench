const FILE_ACCENTS: Record<string, string> = {
  ts: "#3178C6",
  tsx: "#3178C6",
  js: "#E8D44D",
  jsx: "#E8D44D",
  mjs: "#E8D44D",
  cjs: "#E8D44D",
  vue: "#41B883",
  rs: "#DEA584",
  json: "#CBCB41",
  css: "#569CD6",
  scss: "#569CD6",
  html: "#E44D26",
  md: "#519ABA",
  toml: "#A074C4",
  yaml: "#A074C4",
  yml: "#A074C4",
  sh: "#73C991",
  ps1: "#73C991",
};

/** Seti-like accent color for a file name, shared by Explorer and Source Control. */
export function fileAccent(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "#8B949E";
  return FILE_ACCENTS[name.slice(dot + 1).toLowerCase()] ?? "#8B949E";
}
