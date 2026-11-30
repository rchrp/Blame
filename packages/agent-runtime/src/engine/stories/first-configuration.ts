// The run configuration of a story's first turn, which its preview tools
// depend on. The one chosen for the story may come after its agent started:
// a start never waits for it, and takes what the request itself says.

import type { ProjectRunConfiguration } from "../../types.js";
import type { HostStory } from "./story.js";

/**
 * The story's run configuration, else the only one its request names: by
 * its full name ("Desktop app"), or by a folder it alone covers, in the
 * request or in the code it quotes. One word ("desktop", "mobile") names
 * nothing: it is as often a page's layout. Without one, the project's
 * default applies.
 */
export function firstRunConfiguration(
  story: Pick<
    HostStory,
    "codeSelectionAttachments" | "runConfigurationId" | "summary" | "title"
  >,
  configurations: readonly ProjectRunConfiguration[],
): string | null | undefined {
  const own = story.runConfigurationId;
  if (configurations.some(({ id }) => id === own)) return own;
  const request = `${story.title}\n${story.summary}`.toLowerCase();
  const quoted = (story.codeSelectionAttachments ?? []).map(({ path }) =>
    folder(path),
  );
  const named = configurations.filter((configuration) => {
    const others = configurations.filter((each) => each !== configuration);
    const name = fullName(configuration);
    if (
      /\s/.test(name) &&
      !others.some((other) => fullName(other) === name) &&
      mentions(request, name)
    )
      return true;
    return folders(configuration)
      .filter(
        (mine) =>
          !others.some((other) =>
            folders(other).some(
              (theirs) => within(mine, theirs) || within(theirs, mine),
            ),
          ),
      )
      .some(
        (mine) =>
          (mine.includes("/") && mentions(request, mine)) ||
          quoted.some((path) => within(path, mine)),
      );
  });
  return named.length === 1 ? named[0]!.id : own;
}

function fullName({ name }: ProjectRunConfiguration) {
  return name.trim().toLowerCase();
}

/** The folders a configuration covers, but the whole project. */
function folders({ cwd, scopes }: ProjectRunConfiguration) {
  return [cwd, ...scopes].map(folder).filter((path) => path && path !== ".");
}

function folder(path: string) {
  return path
    .trim()
    .toLowerCase()
    .replace(/^\.\//, "")
    .replace(/(\/\*{1,2})?\/?$/, "");
}

function within(path: string, parent: string) {
  return path === parent || path.startsWith(`${parent}/`);
}

/** As a whole: neither the end of another path, nor the start of a longer name. */
function mentions(text: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w./-])(\\./)?${escaped}($|[^\\w-])`, "u").test(
    text,
  );
}
