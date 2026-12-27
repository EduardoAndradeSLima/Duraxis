import path from "node:path";

export function scanDestination(directory, file, paths = path) {
  const destination = paths.resolve(directory, file);
  if (!destination.startsWith(directory + paths.sep)) throw new Error("Invalid repository path");
  return destination;
}
