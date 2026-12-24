import type { PlayerSrc } from "@/app/navigation/view";
import { localLibraryReady, readLocalLibrary } from "@/features/library/local-library";
import { localPlayerSrc } from "@/features/library/local-library/player-src";
import { localPathKey } from "@/features/library/local-library/removals";

/**
 * What to play for a file opened from Explorer or dropped on the window. A file
 * from the library keeps its title, episode, subtitles and resume position.
 */
export async function playerSrcForPath(path: string): Promise<PlayerSrc> {
  // The library may still be loading when a file started the app. Playing the
  // file must not depend on it.
  await Promise.race([localLibraryReady(), new Promise((done) => setTimeout(done, 1500))]);
  const key = localPathKey(path);
  const entry = readLocalLibrary().find((item) => localPathKey(item.path) === key);
  if (entry) return localPlayerSrc(entry);
  const name = (path.split(/[\\/]/).pop() || "Video").replace(/\.[^.]+$/, "");
  return {
    meta: { id: `local:${path}`, type: "movie", name },
    url: path,
    title: name,
    notWebReady: true,
  };
}
