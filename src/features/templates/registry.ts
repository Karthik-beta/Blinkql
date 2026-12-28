// Every template in ./library, one file each, so adding a template never touches a shared file: the
// landing page and the docs list the same files (./site.ts).
import type { Template } from "./template";

// Only the default exports, so the bundle leaves out each file's text for the docs.
const modules = import.meta.glob<Template>(["./library/*.ts", "!./library/*.test.ts"], {
  eager: true,
  import: "default",
});

/** The templates, by title. */
export const templates: readonly Template[] = Object.values(modules).sort((a, b) =>
  a.title.localeCompare(b.title),
);
