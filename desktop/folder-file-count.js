"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const FOLDER_FILE_COUNT_LIMIT = 1000;

async function countFolderFiles(folderPath) {
  let directoriesRemaining = FOLDER_FILE_COUNT_LIMIT;
  const walk = async (directory, filesRemaining) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.isFile()) {
        if (++count === filesRemaining) return count;
        continue;
      }
      if (!entry.isDirectory()) continue;
      if (directoriesRemaining === 0) return null;
      directoriesRemaining--;
      const child = path.join(directory, entry.name);
      if ((await fs.lstat(child)).isSymbolicLink()) continue;
      const childCount = await walk(child, filesRemaining - count);
      if (childCount === null) return null;
      count += childCount;
      if (count === filesRemaining) break;
    }
    return count;
  };
  return walk(folderPath, FOLDER_FILE_COUNT_LIMIT);
}

module.exports = { countFolderFiles, FOLDER_FILE_COUNT_LIMIT };
