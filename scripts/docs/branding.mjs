import { dirname, relative } from "node:path";

export function brandingHeader(path) {
  const logo = path.startsWith("packages/")
    ? "https://raw.githubusercontent.com/Joaopdiasventura/Duraxis/main/assets/logo.svg"
    : relative(dirname(path), "assets/logo.svg");
  return `<p align="center">\n  <img src="${logo}" alt="Duraxis" width="320">\n</p>\n\n<p align="center"><strong>Your application. Your storage. Your database.</strong></p>\n\n`;
}
