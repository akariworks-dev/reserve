import { readFile, readdir, writeFile } from "node:fs/promises";

const source = new URL("../../docs/", import.meta.url);
const target = new URL("../src/content/docs/", import.meta.url);
const repo = "https://github.com/wojtowicz-artur/reservation-engine/blob/main/";

// Keep Markdown readable on GitHub and give Starlight the same content with site routes.
export async function syncDocs() {
  const packages = new URL("../../packages/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("engine/package.json", packages), "utf8"));
  for (const [file, slug] of [["README.md", "engine"], ["integration.md", "integration"]]) {
    const [heading, ...lines] = (await readFile(new URL(file, packages), "utf8")).split("\n");
    const title = heading.slice(2) + " · v" + manifest.version;
    const body = lines.join("\n")
      .replaceAll("](./integration.md", "](/integration/")
      .replaceAll("](./", "](" + repo + "packages/")
      .replace(/\[([^\]]+)\]\(https:\/\/github.com\/wojtowicz-artur\/payload-reserve\/actions\/runs\/\d+\)/g, "$1");
    await writeFile(new URL(slug + ".md", target), "---\ntitle: " + JSON.stringify(title) + "\n---\n" + body);
  }

  for (const file of await readdir(source)) {
    if (!file.endsWith(".md")) continue;
    const markdown = await readFile(new URL(file, source), "utf8");
    const [heading, ...lines] = markdown.split("\n");
    if (!heading.startsWith("# ")) throw new Error("Missing title in docs/" + file);
    const body = lines.join("\n")
      .replace(/(?:\n---\s*)?\n[←↑] .*\s*$/, "")
      .replace(/\]\(\.\/([\w-]+)\.md(?=[#)])/g, "](/$1/")
      .replaceAll("](../website/README.md#booking-demo)", "](/#demo)")
      .replaceAll("](../website/public/releases/", "](/releases/")
      .replaceAll("](../", "](" + repo)
      .replaceAll("](./architecture/", "](" + repo + "docs/architecture/");
    const start = file === "getting-started.md"
      ? "This guide covers the Payload 3 plugin. For PostgreSQL or Payload 4, see the [standalone engine](/engine/) and [integration guide](/integration/).\n\n"
      : "";
    const frontmatter = "---\ntitle: " + JSON.stringify(heading.slice(2)) + "\n---\n\n";
    await writeFile(new URL(file, target), frontmatter + start + body.trim() + "\n");
  }
}
